import type { PatchGraph } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import {
    buildDisplayPatchSnapshot,
    type DisplayPatchSnapshot,
} from '../../shared/dsl/displaySnapshot';
import type {
    PatchUpdateDiff,
    SlotStatusEntry,
} from '../../shared/dsl/slotTypes';

export interface SlotRunState {
    bufferId: string | null;
    runSeq: number;
    snapshot: DisplayPatchSnapshot | null;
}

const EMPTY_STATE: SlotRunState = {
    bufferId: null,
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
        dialect: 'sl2',
        recover: true,
    });
    const tree = buildPatchDocumentTree(parsed);
    const snapshot = buildDisplayPatchSnapshot(
        tree,
        params.diff,
        params.statuses,
        params.patch,
    );
    currentState = {
        bufferId: params.bufferId,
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

export function clearSlotRunState(): void {
    if (currentState.snapshot === null && currentState.bufferId === null) {
        return;
    }
    currentState = {
        bufferId: null,
        runSeq: currentState.runSeq + 1,
        snapshot: null,
    };
    notify();
}
