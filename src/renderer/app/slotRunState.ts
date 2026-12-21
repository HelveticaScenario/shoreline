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
    snapshot: DisplayPatchSnapshot | null;
    /** Last committed `sourceText` per slot ID for dirty-state detection. */
    committedSources: ReadonlyMap<string, string>;
}

const EMPTY_STATE: SlotRunState = {
    bufferId: null,
    committedSources: new Map(),
    runSeq: 0,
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
    /** Exact assembled source the engine plays, when a scoped run makes it differ from `source`. */
    committedSource?: string;
    diff?: PatchUpdateDiff;
    patch?: Pick<PatchGraph, 'slots' | 'mixer' | 'controlGroups'>;
}

export function recordSlotRun(params: SlotRunPayload): void {
    if (!params.diff && !params.patch) {
        clearSlotRunState();
        return;
    }
    const tree = buildPatchDocumentTree(
        parseShoreline(params.source, { cache: false, recover: true }),
    );
    const snapshot = buildDisplayPatchSnapshot(tree, params.diff, params.patch);
    const committedTree =
        params.committedSource && params.committedSource !== params.source
            ? buildPatchDocumentTree(
                  parseShoreline(params.committedSource, {
                      cache: false,
                      recover: true,
                  }),
              )
            : tree;
    // Every slot of `committedTree` plays, including slots deleted in the
    // live editor that a scoped run keeps, so restoring one by Undo reads
    // as clean at once.
    const committedSources = new Map(
        committedTree.slots.map((s) => [s.id, s.sourceText]),
    );

    currentState = {
        bufferId: params.bufferId,
        committedSources,
        runSeq: currentState.runSeq + 1,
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

/** What a control intent edits, without the value it sets. An intent
 *  that edits by steps (EQ, keyframes) is its own identity. */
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
        default:
            return intent;
    }
}

/**
 * Mirror a live-applied UI control edit into `committedSources` for the
 * running buffer so already-live edits (mute, solo, `$slider`, `$toggleBtn`,
 * mixer gain/pan/send, EQ, keyframes) never highlight as unapplied dirty diffs.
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
    const updated = applyLiveControlIntentToSlotSources(
        currentState.committedSources,
        intent,
        { liveAnchor, style },
    );
    if (!updated) {
        return;
    }
    recordInEngine(intent, liveAnchor);
    const nextCommitted = new Map(currentState.committedSources);
    nextCommitted.set(updated.slotId, updated.nextSourceText);
    currentState = {
        ...currentState,
        committedSources: nextCommitted,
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
    liveAnchor?: LiveControlAnchor,
): void {
    const intent = controlApplyEventToIntent(event);
    if (intent) {
        syncCommittedControlIntent(bufferId, intent, style, liveAnchor);
    }
}

export function clearSlotRunState(): void {
    if (currentState.snapshot === null && currentState.bufferId === null) {
        return;
    }
    currentState = {
        bufferId: null,
        committedSources: new Map(),
        runSeq: currentState.runSeq + 1,
        snapshot: null,
    };
    notify();
}
