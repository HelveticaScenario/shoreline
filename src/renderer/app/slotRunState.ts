import type { PatchGraph } from '@modular/core';
import {
    buildPatchDocumentTree,
    parseShoreline,
    type CodeStyle,
} from '@shoreline/lang';
import {
    buildDisplayPatchSnapshot,
    type DisplayPatchSnapshot,
} from '../../shared/dsl/displaySnapshot';
import type {
    PatchUpdateDiff,
    SlotBlockReason,
    SlotStatusEntry,
} from '../../shared/dsl/slotTypes';
import {
    applyLiveControlEventToSlotSources,
    applyLiveControlIntentToSlotSources,
} from '../../shared/liveControlSlotSync';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';

export interface RecordedSlotRuntimeStatus {
    change: 'stale' | 'hole';
    reason?: SlotBlockReason;
    blockers?: readonly string[];
    errorMessage?: string;
    /** Source slice of the slot when this status was recorded. */
    recordedSourceText?: string;
}

export interface SlotRunState {
    bufferId: string | null;
    runSeq: number;
    snapshot: DisplayPatchSnapshot | null;
    /** Last cleanly committed `sourceText` per slot ID for dirty-state detection. */
    committedSources: ReadonlyMap<string, string>;
    /** Runtime/merge failure statuses from the latest run, keyed by slot ID. */
    runtimeStatuses: ReadonlyMap<string, RecordedSlotRuntimeStatus>;
}

const EMPTY_STATE: SlotRunState = {
    bufferId: null,
    committedSources: new Map(),
    runSeq: 0,
    runtimeStatuses: new Map(),
    snapshot: null,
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

export interface SlotRunPayload {
    bufferId: string;
    source: string;
    /** Exact assembled source actually executed by the audio engine (may differ from `source` on partial/scoped runs). */
    committedSource?: string;
    diff?: PatchUpdateDiff;
    statuses?: readonly SlotStatusEntry[];
    patch?: Pick<PatchGraph, 'slots' | 'mixer' | 'controlGroups'>;
}

export function recordSlotRun(params: SlotRunPayload): void {
    if (
        !params.diff &&
        (!params.statuses || params.statuses.length === 0) &&
        !params.patch
    ) {
        clearSlotRunState();
        return;
    }
    const parsed = parseShoreline(params.source, {
        cache: false,
        recover: true,
    });
    const tree = buildPatchDocumentTree(parsed);
    const snapshot = buildDisplayPatchSnapshot(
        tree,
        params.diff,
        params.statuses,
        params.patch,
    );

    const committedTree =
        params.committedSource && params.committedSource !== params.source
            ? buildPatchDocumentTree(
                  parseShoreline(params.committedSource, {
                      cache: false,
                      recover: true,
                  }),
              )
            : tree;

    const prevCommitted =
        currentState.bufferId === params.bufferId
            ? currentState.committedSources
            : new Map<string, string>();
    const nextCommitted = new Map<string, string>();
    const runtimeStatuses = new Map<string, RecordedSlotRuntimeStatus>();
    const liveSlotTextById = new Map(
        tree.slots.map((s) => [s.id, s.sourceText]),
    );
    const committedSlotTextById = new Map(
        committedTree.slots.map((s) => [s.id, s.sourceText]),
    );

    const holeOrStaleIds = new Set<string>();
    for (const slot of snapshot.slots) {
        if (slot.change === 'hole' || slot.change === 'stale') {
            holeOrStaleIds.add(slot.id);
        }
    }

    // Seed with every slot actually running in `committedTree` (including slots
    // deleted in the live editor that remain running during a scoped apply) so
    // restoring them via Undo immediately recognizes them as clean. Exclude
    // `hole` and `stale` slots so unapplied broken slots are never mistaken for
    // committed audio when `committedSource === source`.
    for (const [slotId, text] of committedSlotTextById) {
        if (!holeOrStaleIds.has(slotId)) {
            nextCommitted.set(slotId, text);
        }
    }

    for (const slot of snapshot.slots) {
        const committedText = committedSlotTextById.get(slot.id);
        const liveText = liveSlotTextById.get(slot.id);
        if (
            slot.change === 'added' ||
            slot.change === 'updated' ||
            slot.change === 'unchanged'
        ) {
            if (committedText !== undefined) {
                nextCommitted.set(slot.id, committedText);
            }
        } else if (slot.change === 'stale') {
            const prior = committedText ?? prevCommitted.get(slot.id);
            if (prior !== undefined) {
                nextCommitted.set(slot.id, prior);
            }
            runtimeStatuses.set(slot.id, {
                blockers: slot.blockers,
                change: 'stale',
                errorMessage: slot.errorMessage,
                reason: slot.reason,
                recordedSourceText: liveText,
            });
        } else if (slot.change === 'hole') {
            runtimeStatuses.set(slot.id, {
                blockers: slot.blockers,
                change: 'hole',
                errorMessage: slot.errorMessage,
                reason: slot.reason,
                recordedSourceText: liveText,
            });
        }
    }

    currentState = {
        bufferId: params.bufferId,
        committedSources: nextCommitted,
        runSeq: currentState.runSeq + 1,
        runtimeStatuses,
        snapshot,
    };
    notify();
}

export function renameSlotRunBuffer(oldId: string, newId: string): void {
    if (oldId === newId || currentState.bufferId !== oldId) {
        return;
    }
    currentState = {
        ...currentState,
        bufferId: newId,
    };
    notify();
}

/**
 * Mirror a live-applied UI control edit into `committedSources` for the
 * running buffer so already-live edits (mute, solo, `$slider`, `$toggleBtn`,
 * mixer gain/pan/send, EQ, keyframes) never highlight as unapplied dirty diffs.
 */
export function syncCommittedControlIntent(
    bufferId: string | null | undefined,
    intent: SemanticControlIntent,
    style?: CodeStyle,
): void {
    if (
        !bufferId ||
        currentState.bufferId !== bufferId ||
        currentState.committedSources.size === 0
    ) {
        return;
    }
    const updated = applyLiveControlIntentToSlotSources(
        currentState.committedSources,
        intent,
        { style },
    );
    if (!updated) {
        return;
    }
    const nextCommitted = new Map(currentState.committedSources);
    nextCommitted.set(updated.slotId, updated.nextSourceText);
    currentState = {
        ...currentState,
        committedSources: nextCommitted,
        runSeq: currentState.runSeq + 1,
    };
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
): void {
    if (
        !bufferId ||
        currentState.bufferId !== bufferId ||
        currentState.committedSources.size === 0
    ) {
        return;
    }
    const updated = applyLiveControlEventToSlotSources(
        currentState.committedSources,
        event,
        style,
    );
    if (!updated) {
        return;
    }
    const nextCommitted = new Map(currentState.committedSources);
    nextCommitted.set(updated.slotId, updated.nextSourceText);
    currentState = {
        ...currentState,
        committedSources: nextCommitted,
        runSeq: currentState.runSeq + 1,
    };
    notify();
}

export function clearSlotRunState(): void {
    if (currentState.snapshot === null && currentState.bufferId === null) {
        return;
    }
    currentState = {
        bufferId: null,
        committedSources: new Map(),
        runSeq: currentState.runSeq + 1,
        runtimeStatuses: new Map(),
        snapshot: null,
    };
    notify();
}
