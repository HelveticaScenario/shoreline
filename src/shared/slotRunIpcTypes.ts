import type { PatchUpdateDiff } from './dsl/slotTypes';

/** The slot-scoping fields of a DSL execute request. */
export interface SlotRunRequest {
    /**
     * Live editor buffer text when executing a Host-assembled multiplayer
     * committed source that differs from the local model; used to remap UI/LSP
     * locations back onto exact editor offsets.
     */
    editorSource?: string;
}

/** The per-slot outcome of a DSL execute result. */
export interface SlotRunResult {
    /** Structured slot-level diff produced by a sub-program update. */
    slotDiff?: PatchUpdateDiff;
}
