import {
    type CodeStyle,
    isSameButLayout,
    type PatchSlotNode,
} from '@shoreline/lang';
import { slotsOf } from '../../shared/patchSlots';
import {
    controlApplyEventToIntent,
    isLiveAppliedControlIntent,
    type LiveControlAnchor,
    playingCallAt,
    playingCallIndex,
    withControlPlaying,
} from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';
import {
    callOf,
    type ControlMove,
    ControlMoves,
    isInline,
    reshapesList,
} from './controlMoves';
import { CONTROL_SETTLE_MS } from './controlWrites';
import { remapPath } from './remapPath';

/** The patch that plays. */
export interface SlotRunState {
    /** The buffer that shows what differs from it; null once that closed. */
    bufferId: string | null;
    /** Bumped by each recorded run and each clear, never by control syncs. */
    runSeq: number;
    /** The slots the last recorded run added or edited. */
    changedSlotIds: ReadonlySet<string>;
    /**
     * What plays, with the controls that have settled since; null while no buffer
     * shows it. `playingSource` has those that still move too.
     */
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

/**
 * Moves that `source` lacks yet. Finding a control's place takes reading the
 * whole patch, which is too slow for each step of a drag.
 */
const unwritten = new ControlMoves();

/** Moves in `source` that the pending runs and Main have yet to hear of. */
const untold = new ControlMoves();

/** The timer that settles the move of each control. */
const settling = new Map<string, ReturnType<typeof setTimeout>>();

/** Tells the pending runs of the same buffer, and Main's record of what plays,
 *  of a move that the playing patch took live. */
function tell({ intent, liveAnchor, madeAt, style }: ControlMove): void {
    const { sourceId } = currentState;
    const options = { liveAnchor, style };
    for (const run of pendingRuns) {
        if (run.sourceId === sourceId) {
            run.moves.push(
                (source) =>
                    withControlPlaying(source, intent, options) ?? source,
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
}

/** Settles the move of control `key`, which `intent` edits. */
function settle(key: string, intent: SemanticControlIntent): void {
    settling.delete(key);
    writeMoves();
    if (isInline(intent)) {
        places.delete(callOf(intent));
    }
    const move = untold.take(key);
    if (move) {
        tell(move);
    }
}

/** Settles every move at once. */
function settleMoves(): void {
    settling.forEach(clearTimeout);
    settling.clear();
    writeMoves();
    places.clear();
    untold.takeAll().forEach(tell);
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

/**
 * Which of the calls that play each EQ or keyframes call is, while several move
 * at once; null for one with no sure place. Moving a control changes the code
 * that tells its call from others, but neither their number nor their order.
 */
const places = new Map<string, number | null>();

/**
 * Finds the place of the call that `move` edits before its first step beside
 * another call's: with every step until then written, what plays has the calls
 * as the live buffer does.
 */
function findPlace({ intent, liveAnchor }: ControlMove): void {
    if (!isInline(intent) || !liveAnchor) {
        return;
    }
    const call = callOf(intent);
    if (places.has(call) || !unwritten.hasOtherCall(call)) {
        return;
    }
    const playing = playingSource();
    places.set(
        call,
        playing === null
            ? null
            : playingCallIndex(playing, intent.kind, liveAnchor),
    );
}

/** Writes `move` in what plays, where it has a sure place. */
function writeMove(move: ControlMove): void {
    const { intent } = move;
    if (!isInline(intent)) {
        writeAt(move, move.liveAnchor);
        return;
    }
    const call = callOf(intent);
    if (untold.hasOtherCall(call)) {
        // Whoever hears of the moves places each in what those before it left.
        untold.takeAll().forEach(tell);
    }
    const place = places.get(call);
    if (place != null) {
        const { source } = currentState;
        writeAt(move, playingCallAt(source ?? '', intent.kind, place));
        return;
    }
    const last = unplaced.get(call);
    const isAsLeft =
        last !== undefined &&
        (move.liveAnchor === undefined ||
            [last.before.source, last.moved].includes(move.liveAnchor.source));
    const liveAnchor = isAsLeft ? last.before : move.liveAnchor;
    if (writeAt(move, liveAnchor)) {
        unplaced.delete(call);
        return;
    }
    const moved =
        move.liveAnchor &&
        withControlPlaying(move.liveAnchor.source, intent, {
            liveAnchor: move.liveAnchor,
            style: move.style,
        });
    if (moved && liveAnchor) {
        unplaced.set(call, { before: liveAnchor, moved });
    }
}

/**
 * Writes `move`, of the call at `liveAnchor` if it is of one, in what plays.
 * Returns whether that has a sure place for it. A run that is on its way can
 * have another value where what plays has this one already, so it is told of
 * that too.
 */
function writeAt(
    move: ControlMove,
    liveAnchor: LiveControlAnchor | undefined,
): boolean {
    const { intent, style } = move;
    const source = withControlPlaying(currentState.source ?? '', intent, {
        liveAnchor,
        style,
    });
    if (source === null) {
        return false;
    }
    untold.add({ ...move, liveAnchor });
    if (source !== currentState.source) {
        currentState = { ...currentState, source };
    }
    return true;
}

/** Writes in `source` the moves it lacks. */
function writeMoves(): void {
    const before = currentState;
    unwritten.takeAll().forEach(writeMove);
    if (currentState !== before) {
        notify();
    }
}

/** What plays, with every control move until now; null while no buffer shows it. */
export function playingSource(): string | null {
    writeMoves();
    return currentState.source;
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
        currentState.source === null ||
        !isLiveAppliedControlIntent(intent)
    ) {
        return;
    }
    const move = { intent, liveAnchor, madeAt: Date.now(), style };
    findPlace(move);
    const key = unwritten.add(move);
    if (reshapesList(intent)) {
        settleMoves();
        return;
    }
    clearTimeout(settling.get(key));
    settling.set(key, setTimeout(settle, CONTROL_SETTLE_MS, key, intent));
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
