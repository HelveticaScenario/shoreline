import type { PatchSlotKind, PatchSlotNode } from '@shoreline/lang';

export type LiveSlotStatus = 'synced' | 'stale_running' | 'hole';

export type SlotBlockReason =
    | 'syntax_error'
    | 'validation_error'
    | 'upstream_error'
    | 'runtime_error'
    | 'blocked_by_dependent'
    | 'unclaimed';

export interface SlotStatusEntry {
    readonly id: string;
    readonly kind: PatchSlotKind;
    readonly name: string | null;
    readonly status: LiveSlotStatus;
    readonly reason?: SlotBlockReason;
    readonly message?: string;
    readonly blockers?: readonly string[];
}

export interface PatchUpdateDiff {
    readonly addedSlots: readonly string[];
    readonly updatedSlots: readonly string[];
    readonly unchangedSlots: readonly string[];
    readonly removedSlots: readonly string[];
    readonly staleSlots: readonly string[];
    readonly holeSlots: readonly string[];
    readonly pinnedDeletedSlots: readonly string[];
}

export interface SlotError {
    readonly slotId: string;
    readonly name: string | null;
    readonly message: string;
}

/**
 * The mixer slot IDs `slot` references symbolically (group parent, bus sends,
 * track taps), each once.
 */
export function symbolicDepsOf(slot: PatchSlotNode): string[] {
    const out = new Set<string>();
    if (slot.deps.groupParent) {
        out.add(slot.deps.groupParent);
    }
    for (const id of slot.deps.busSends) {
        out.add(id);
    }
    for (const id of slot.deps.trackTaps) {
        out.add(id);
    }
    return [...out];
}
