import {
    type CodeStyle,
    isSameButLayout,
    type PatchSlotNode,
} from '@shoreline/lang';
import { slotsOf } from '../../shared/patchSlots';
import {
    controlApplyEventToIntent,
    type LiveControlAnchor,
    type PlayingControlOptions,
    withControlPlaying,
} from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';
import { remapPath } from './remapPath';

/** The patch that plays. */
export interface SlotRunState {
    /** The buffer that shows what differs from it; null once that closed. */
    bufferId: string | null;
    /** Bumped by each recorded run and each clear, never by control syncs. */
    runSeq: number;
    /** The slots the last recorded run added or edited. */
    changedSlotIds: ReadonlySet<string>;
    /** What plays, with each control moved since; null while no buffer shows it. */
    source: string | null;
    /** The stable id of its buffer, which Main knows the run by. */
    sourceId: string | null;
}

const EMPTY_STATE: SlotRunState = {
    bufferId: null,
    changedSlotIds: new Set(),
    runSeq: 0,
    source: null,
    sourceId: null,
};

let currentState: SlotRunState = EMPTY_STATE;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) {
        listener();
    }
}

export function subscribeSlotRunState(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getSlotRunState(): SlotRunState {
    return currentState;
}

/** A run between its source being read and its patch taking over. */
export interface PendingSlotRun {
    bufferId: string;
    readonly sourceId: string | null;
    /** The source it was sent with, or the one Main says it plays of that. */
    source: string;
    /** Whether its untitled buffer has closed, whose id a new one can take. */
    isClosed: boolean;
    /** Writes each control moved since in a source, as the engine moves it in
     *  the run's patch too. */
    readonly moves: ((source: string) => string)[];
    /** Called once it plays. */
    onPlays?: () => void;
}

const pendingRuns = new Set<PendingSlotRun>();

/**
 * Starts a run of `source`, which has just been read from buffer `bufferId`.
 * It ends with `recordSlotRun` once its patch plays, or with `dropSlotRun`.
 */
export function beginSlotRun(
    sent: Pick<PendingSlotRun, 'bufferId' | 'source' | 'sourceId'>,
): PendingSlotRun {
    // Its source has the controls moved until here.
    settleMoves();
    const run: PendingSlotRun = { ...sent, isClosed: false, moves: [] };
    pendingRuns.add(run);
    return run;
}

/** Ends a run whose patch never plays. */
export function dropSlotRun(run: PendingSlotRun): void {
    pendingRuns.delete(run);
}

/** Calls `onPlays`, in place of an earlier one, once the last run sent of
 *  `bufferId` plays, if one is on its way. */
export function whenSentRunPlays(bufferId: string, onPlays: () => void): void {
    const run = [...pendingRuns].findLast(
        (each) => each.bufferId === bufferId && !each.isClosed,
    );
    if (run) {
        run.onPlays = onPlays;
    }
}

/**
 * Records that the patch of `run` plays. One that `wasPlaying` already when
 * this window loaded changes nothing.
 */
export function recordSlotRun(run: PendingSlotRun, wasPlaying = false): void {
    settleMoves();
    unplaced.clear();
    pendingRuns.delete(run);
    const { bufferId, sourceId } = run;
    // The engine plays a patch that switches buffers as it was sent.
    const isSameBuffer = currentState.sourceId === sourceId;
    const moves = isSameBuffer ? run.moves : [];
    const source = moves.reduce((moved, move) => move(moved), run.source);
    const before = isSameBuffer ? currentState.source : null;
    const played = new Map(
        slotsOf(wasPlaying ? source : (before ?? '')).map((slot) => [
            slot.id,
            slot,
        ]),
    );
    // An update has the layout that others gave the rest of the patch too.
    const isChanged = (slot: PatchSlotNode) => {
        const was = played.get(slot.id);
        return !was || !isSameButLayout(was, slot);
    };
    if (run.isClosed) {
        currentState = {
            ...EMPTY_STATE,
            runSeq: currentState.runSeq + 1,
            sourceId,
        };
        notify();
        run.onPlays?.();
        return;
    }
    currentState = {
        bufferId,
        changedSlotIds: new Set(
            slotsOf(source)
                .filter(isChanged)
                .map(({ id }) => id),
        ),
        runSeq: currentState.runSeq + 1,
        source,
        sourceId,
    };
    notify();
    run.onPlays?.();
}

/** The slots the last recorded run changed, where they are in `source`. */
export function changedSlotsIn(source: string): PatchSlotNode[] {
    const { changedSlotIds } = currentState;
    return changedSlotIds.size === 0
        ? []
        : slotsOf(source).filter((slot) => changedSlotIds.has(slot.id));
}

/** Follows a run's buffer to its new id. `oldId` may also be a folder that
 *  holds the buffer's file. */
export function renameSlotRunBuffer(oldId: string, newId: string): void {
    if (oldId === newId) {
        return;
    }
    for (const run of pendingRuns) {
        run.bufferId = remapPath(run.bufferId, oldId, newId);
    }
    const { bufferId } = currentState;
    const movedId = bufferId && remapPath(bufferId, oldId, newId);
    if (movedId !== bufferId) {
        currentState = { ...currentState, bufferId: movedId };
        notify();
    }
}

/**
 * Forgets what the untitled buffer `bufferId` plays or is about to, as it has
 * closed and a new one can take its id. Its patch plays on, so the controls
 * still reach it by its `sourceId`.
 */
export function closeSlotRunBuffer(bufferId: string): void {
    for (const run of pendingRuns) {
        run.isClosed ||= run.bufferId === bufferId;
    }
    if (currentState.bufferId === bufferId) {
        settleMoves();
        unplaced.clear();
        currentState = {
            ...EMPTY_STATE,
            runSeq: currentState.runSeq + 1,
            sourceId: currentState.sourceId,
        };
        notify();
    }
}

/** How long a control holds still before its move counts as settled, so a
 *  drag is written once, at its resting value, rather than every step. */
const SETTLE_MS = 120;

/** The latest move of each control yet to settle, oldest first. */
const unsettled = new Map<
    string,
    {
        liveAnchor: LiveControlAnchor | undefined;
        settle: () => void;
        timer: ReturnType<typeof setTimeout>;
    }
>();

/** Settles every move at once. */
function settleMoves(): void {
    for (const { settle, timer } of unsettled.values()) {
        clearTimeout(timer);
        settle();
    }
}

/**
 * Once `intent`, which the playing patch took live, settles, writes it in the
 * pending runs of the same buffer and in Main's record of what plays.
 */
function settleLater(
    intent: SemanticControlIntent,
    options: PlayingControlOptions,
): void {
    const { sourceId } = currentState;
    const madeAt = Date.now();
    const key = JSON.stringify(controlIdentity(intent));
    const last = unsettled.get(key);
    clearTimeout(last?.timer);
    unsettled.delete(key);
    // The runs and Main's record have the control as it was before its first
    // unsettled move, so they find its call by the text from before that one.
    const { liveAnchor } = last ?? options;
    const settle = () => {
        unsettled.delete(key);
        for (const run of pendingRuns) {
            if (run.sourceId === sourceId) {
                run.moves.push(
                    (source) =>
                        withControlPlaying(source, intent, {
                            ...options,
                            liveAnchor,
                        }) ?? source,
                );
            }
        }
        const synth =
            typeof window === 'undefined'
                ? undefined
                : window.electronAPI?.synthesizer;
        void synth
            ?.commitLiveControl?.(sourceId, intent, madeAt, liveAnchor)
            .catch(() => {});
    };
    unsettled.set(key, {
        liveAnchor,
        settle,
        timer: setTimeout(settle, SETTLE_MS),
    });
}

/**
 * The live buffer from before the first move of each EQ or keyframes call that
 * had no sure place in what plays, and as its last move left it. What plays
 * still has the call as it is in the first, so its later moves are placed by
 * that too, until anything else is edited.
 */
const unplaced = new Map<
    string,
    { before: LiveControlAnchor; moved: string }
>();

/** What a control intent edits, without the value it sets. An op that
 *  reshapes a list (EQ, keyframes) is its own identity. */
function controlIdentity(intent: SemanticControlIntent): unknown {
    switch (intent.kind) {
        case 'slider':
        case 'button':
        case 'groupCollapse':
            return [intent.kind, intent.group, intent.label];
        case 'tempo':
            return [intent.kind];
        case 'mixer': {
            const { action } = intent;
            return [
                intent.kind,
                intent.trackKey,
                intent.main,
                action.type,
                action.type === 'state' ? action.prop : undefined,
                'target' in action ? action.target : undefined,
                'level' in action ? action.level : undefined,
            ];
        }
        case 'eq':
            return [
                intent.kind,
                intent.anchorRelPos ?? intent.anchorOffset,
                intent.target,
                intent.laneOp,
                intent.ops.map((op) =>
                    op.kind === 'set' ? [op.index, op.field] : op,
                ),
            ];
        case 'keyframes':
            return [
                intent.kind,
                intent.anchorRelPos ?? intent.anchorOffset,
                intent.expectedCount,
                intent.ops.map((op) => {
                    if (op.kind === 'setLiteral') {
                        return [op.index, op.field, op.lane];
                    }
                    return op.op.kind === 'curve'
                        ? [op.op.index, op.op.kind]
                        : op;
                }),
            ];
        default:
            return intent;
    }
}

/**
 * Writes a live-applied UI control edit in what plays of the running buffer,
 * and in its pending runs, so already-live edits (mute, solo,
 * `$slider`, `$toggleBtn`, mixer gain/pan/send, EQ, keyframes) never highlight
 * as unapplied dirty diffs.
 * An `eq`/`keyframes` intent edits the call at `liveAnchor`, its call in the
 * live buffer; without one it lands only where a single call accepts it.
 */
export function syncCommittedControlIntent(
    bufferId: string | null | undefined,
    intent: SemanticControlIntent,
    style?: CodeStyle,
    liveAnchor?: LiveControlAnchor,
): void {
    if (
        !bufferId ||
        currentState.bufferId !== bufferId ||
        currentState.source === null
    ) {
        return;
    }
    const call = JSON.stringify(
        intent.kind === 'eq' || intent.kind === 'keyframes'
            ? [intent.kind, intent.anchorRelPos ?? intent.anchorOffset]
            : intent.kind,
    );
    const last = unplaced.get(call);
    const isAsLeft =
        last !== undefined &&
        (liveAnchor === undefined ||
            [last.before.source, last.moved].includes(liveAnchor.source));
    const options = { liveAnchor: isAsLeft ? last.before : liveAnchor, style };
    const source = withControlPlaying(currentState.source, intent, options);
    if (source === null) {
        const moved =
            liveAnchor &&
            withControlPlaying(liveAnchor.source, intent, {
                liveAnchor,
                style,
            });
        if (moved && options.liveAnchor) {
            unplaced.set(call, { before: options.liveAnchor, moved });
        }
        return;
    }
    unplaced.delete(call);
    settleLater(intent, options);
    currentState = { ...currentState, source };
    notify();
}

/**
 * Writes a remote live-applied `SessionControlApplyEvent` in what plays of the
 * running buffer, so peers never highlight live controls as dirty.
 */
export function syncCommittedControlEvent(
    bufferId: string | null | undefined,
    event: SessionControlApplyEvent,
    style?: CodeStyle,
    liveAnchor?: LiveControlAnchor,
): void {
    const intent = controlApplyEventToIntent(event);
    if (intent) {
        syncCommittedControlIntent(bufferId, intent, style, liveAnchor);
    }
}

export function clearSlotRunState(): void {
    settleMoves();
    unplaced.clear();
    if (currentState.sourceId === null && currentState.bufferId === null) {
        return;
    }
    currentState = { ...EMPTY_STATE, runSeq: currentState.runSeq + 1 };
    notify();
}
