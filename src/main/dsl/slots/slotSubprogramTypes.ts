import type { PatchGraph, ValidationError } from '@modular/core';
import type { PatchDocumentTree, ShorelineDiagnostic } from '@shoreline/lang';
import type { DSLExecutionOptions, DSLExecutionResult } from '../executor';
import type {
    PatchUpdateDiff,
    SlotMergePlan,
    SlotStatusEntry,
} from '../slotRegistry';
import type { SlotError } from '../../../shared/dsl/slotTypes';

export type { SlotError };

export interface SlotTranspileResult {
    status: 'ok';
    jsCode: string;
    sourceMapText: string;
}

export interface SlotSubprogramTranspiler {
    transpile(
        loweredCode: string,
    ): Promise<
        | SlotTranspileResult
        | { status: 'refused'; diagnostics: ShorelineDiagnostic[] }
        | { status: 'unavailable'; reason: string }
    >;
}

export interface SlotSubprogramOptions extends Omit<
    DSLExecutionOptions,
    'slotRunner' | 'extraTrackNames' | 'skipFinalize'
> {
    /** Optional slot subset to commit (e.g. multiplayer user's claimed slots). */
    targetSlotIds?: ReadonlySet<string>;
    /**
     * Optional live editor text when `source` is a Host-assembled committed
     * multiplayer snapshot that differs from the local editor buffer; remaps
     * returned UI/LSP coordinates onto `editorSource`.
     */
    editorSource?: string;
    /** Optional graph validator (e.g. Rust `validatePatchGraph`) for per-slot validation isolation. */
    validatePatch?: (patch: PatchGraph) => readonly ValidationError[];
    /**
     * When true (default), commits the plan into `registry` immediately upon
     * success. Set false when the caller commits only after an async race
     * guard (`patchRuns.run`).
     */
    autoCommit?: boolean;
}

export type SlotSubprogramResult =
    | {
          status: 'ok';
          /** True when one or more slots were stale, hole, pinned, or excluded by scope. */
          partial: boolean;
          execution: DSLExecutionResult;
          diff: PatchUpdateDiff;
          slotStatuses: readonly SlotStatusEntry[];
          slotErrors: readonly SlotError[];
          diagnostics: readonly ShorelineDiagnostic[];
          /** The validated merge; committing `plan.nextCommitted` records what `execution` plays. */
          plan: SlotMergePlan;
          tree: PatchDocumentTree;
          /** Remap UI/LSP coordinates on `execution` onto a live `editorSource` that differs from `source`. */
          remapForEditor: (editorSource: string) => void;
      }
    | {
          status: 'refused';
          /** Diagnostics that caused the refusal, in `source` coordinates; empty when `slotErrors` say why. */
          diagnostics: readonly ShorelineDiagnostic[];
          slotStatuses: readonly SlotStatusEntry[];
          slotErrors: readonly SlotError[];
          diff: PatchUpdateDiff;
          tree: PatchDocumentTree;
      }
    | {
          status: 'unavailable';
          reason: string;
      };

export type SlotsRefused = Extract<SlotSubprogramResult, { status: 'refused' }>;
