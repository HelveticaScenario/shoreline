import {
    buildPatchDocumentTree,
    parseShoreline,
    type CodeStyle,
    type PatchSlotNode,
} from '@shoreline/lang';
import { assembleCommittedSource } from '../../shared/dsl/slotAssembly';
import type { PatchUpdateDiff } from '../../shared/dsl/slotTypes';
import {
    applyLiveControlIntentToSlotSources,
    controlApplyEventToIntent,
    type LiveControlAnchor,
} from '../../shared/liveControlSlotSync';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';

export interface SlotRunState {
    bufferId: string | null;
    /** Bumped by each recorded run and each clear, never by control syncs. */
    runSeq: number;
    /** The slots the last recorded run added or edited. */
    changedSlotIds: ReadonlySet<string>;
    /** Last committed `sourceText` per slot ID for dirty-state detection. */
    committedSources: ReadonlyMap<string, string>;
}

const EMPTY_STATE: SlotRunState = {
    bufferId: null,
    changedSlotIds: new Set(),
    committedSources: new Map(),
    runSeq: 0,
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

/** A control edit the engine plays, as `syncCommittedControlIntent` takes it. */
interface LiveControlEdit {
    intent: SemanticControlIntent;
    liveAnchor?: LiveControlAnchor;
    style?: CodeStyle;
}

/** A run between its source being read and its patch taking over. */
export interface PendingSlotRun {
    bufferId: string;
    /** The control edits made since, which its source lacks and the engine
     *  replays on top of its patch. */
    readonly controls: LiveControlEdit[];
}

const pendingRuns = new Set<PendingSlotRun>();

/**
 * Starts a run of `bufferId`, whose source has just been read. It ends with
 * `recordSlotRun` once its patch plays, or with `dropSlotRun`.
 */
export function beginSlotRun(bufferId: string): PendingSlotRun {
    const run: PendingSlotRun = { bufferId, controls: [] };
    pendingRuns.add(run);
    return run;
}

/** Ends a run whose patch never plays. */
export function dropSlotRun(run: PendingSlotRun): void {
    pendingRuns.delete(run);
}

/**
 * Records that the patch of `run`, compiled from `source`, plays. `diff` is
 * how its slots differ from the patch it replaced, absent when the run had no
 * slots to compare.
 */
export function recordSlotRun(
    run: PendingSlotRun,
    { diff, source }: { diff?: PatchUpdateDiff; source: string },
): void {
    pendingRuns.delete(run);
    if (!diff) {
        clearSlotRunState();
        return;
    }
    // Every slot of `source` plays, including slots deleted in the live
    // editor that a scoped run keeps, so restoring one by Undo reads as clean
    // at once.
    let committedSources = new Map(
        slotsOf(source).map((s) => [s.id, s.sourceText]),
    );
    for (const { intent, liveAnchor, style } of run.controls) {
        committedSources =
            withControlEdit(committedSources, intent, style, liveAnchor) ??
            committedSources;
    }
    currentState = {
        bufferId: run.bufferId,
        changedSlotIds: new Set([...diff.addedSlots, ...diff.updatedSlots]),
        committedSources,
        runSeq: currentState.runSeq + 1,
    };
    notify();
}

/** The patch `bufferId` plays, or null when it plays none. */
export function playedSource(bufferId: string): string | null {
    const { bufferId: playing, committedSources } = currentState;
    return playing === bufferId
        ? assembleCommittedSource(
              [...committedSources.values()].map((sourceText) => ({
                  sourceText,
              })),
          )
        : null;
}

/** The slots the last recorded run changed, where they are in `source`. */
export function changedSlotsIn(source: string): PatchSlotNode[] {
    const { changedSlotIds } = currentState;
    return changedSlotIds.size === 0
        ? []
        : slotsOf(source).filter((slot) => changedSlotIds.has(slot.id));
}

function slotsOf(source: string): readonly PatchSlotNode[] {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    ).slots;
}

export function renameSlotRunBuffer(oldId: string, newId: string): void {
    if (oldId === newId) {
        return;
    }
    for (const run of pendingRuns) {
        if (run.bufferId === oldId) {
            run.bufferId = newId;
        }
    }
    if (currentState.bufferId === oldId) {
        currentState = { ...currentState, bufferId: newId };
        notify();
    }
}

/** `sources` with `intent` applied, or null when it lands in none of them. */
function withControlEdit(
    sources: ReadonlyMap<string, string>,
    intent: SemanticControlIntent,
    style: CodeStyle | undefined,
    liveAnchor: LiveControlAnchor | undefined,
): Map<string, string> | null {
    const updated = applyLiveControlIntentToSlotSources(sources, intent, {
        liveAnchor,
        style,
    });
    return (
        updated && new Map(sources).set(updated.slotId, updated.nextSourceText)
    );
}

/** How long a control holds still before Main records it, so a drag
 *  sends its resting value once rather than every step. */
const RECORD_SETTLE_MS = 120;

const pendingRecords = new Map<string, ReturnType<typeof setTimeout>>();

/** Tells Main the playing patch took `intent` live, so a session hosted
 *  from here hands peers the patch as it sounds. */
function recordInEngine(
    intent: SemanticControlIntent,
    liveAnchor: LiveControlAnchor | undefined,
): void {
    const synth =
        typeof window === 'undefined'
            ? undefined
            : window.electronAPI?.synthesizer;
    if (!synth?.commitLiveControl) {
        return;
    }
    const key = JSON.stringify(controlIdentity(intent));
    clearTimeout(pendingRecords.get(key));
    pendingRecords.set(
        key,
        setTimeout(() => {
            pendingRecords.delete(key);
            void synth.commitLiveControl(intent, liveAnchor).catch(() => {});
        }, RECORD_SETTLE_MS),
    );
}

/** What a control intent edits, without the value it sets. An op that
 *  reshapes a list (EQ, keyframes) is its own identity. */
function controlIdentity(intent: SemanticControlIntent): unknown {
    switch (intent.kind) {
        case 'slider':
        case 'button':
        case 'groupCollapse':
            return [intent.kind, intent.group, intent.label];
        case 'mixer': {
            const { action } = intent;
            return [
                intent.kind,
                intent.trackKey,
                intent.main,
                action.type,
                action.type === 'state' ? action.prop : undefined,
                'target' in action ? action.target : undefined,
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
 * Mirror a live-applied UI control edit into `committedSources` for the
 * running buffer, and into its pending runs, so already-live edits (mute, solo,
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
        currentState.committedSources.size === 0
    ) {
        return;
    }
    const committedSources = withControlEdit(
        currentState.committedSources,
        intent,
        style,
        liveAnchor,
    );
    if (!committedSources) {
        return;
    }
    recordInEngine(intent, liveAnchor);
    for (const run of pendingRuns) {
        if (run.bufferId === bufferId) {
            run.controls.push({ intent, liveAnchor, style });
        }
    }
    currentState = { ...currentState, committedSources };
    notify();
}

/**
 * Mirror a remote live-applied `SessionControlApplyEvent` into the running
 * buffer's `committedSources` so peers never highlight live controls as dirty.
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
    if (currentState.bufferId === null) {
        return;
    }
    currentState = { ...EMPTY_STATE, runSeq: currentState.runSeq + 1 };
    notify();
}
