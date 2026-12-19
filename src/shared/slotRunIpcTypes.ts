import type {
    PatchUpdateDiff,
    SlotError,
    SlotStatusEntry,
} from './dsl/slotTypes';

/** The slot-scoping fields of a DSL execute request. */
export interface SlotRunRequest {
    /**
     * Live editor buffer text when executing a Host-assembled multiplayer
     * committed source that differs from the local model; used to remap UI/LSP
     * locations back onto exact editor offsets.
     */
    editorSource?: string;
    /** When set, restricts sub-program commits to the given slot IDs (e.g. claimed tracks). */
    targetSlotIds?: string[];
}

/** The per-slot outcome of a DSL execute result. */
export interface SlotRunResult {
    /** True when a sub-program update held stale/hole slots while updating valid slots. */
    partial?: boolean;
    /** Structured slot-level diff produced by a sub-program update. */
    slotDiff?: PatchUpdateDiff;
    /** Per-slot runtime status (`synced`, `stale_running`, `hole`) for patch slots. */
    slotStatuses?: readonly SlotStatusEntry[];
    /** Non-fatal per-slot errors from a partial sub-program update. */
    slotErrors?: readonly SlotError[];
}
