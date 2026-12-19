import type { PatchSlotKind } from '@shoreline/lang';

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

export interface Sl2SlotError {
    readonly slotId: string;
    readonly name: string | null;
    readonly message: string;
}
