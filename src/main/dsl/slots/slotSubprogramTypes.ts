import type { PatchGraph, ValidationError } from '@modular/core';
import type { PatchDocumentTree, ShorelineDiagnostic } from '@shoreline/lang';
import type { DSLExecutionOptions, DSLExecutionResult } from '../executor';
import type { PatchUpdateDiff, SlotMergePlan } from '../slotRegistry';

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

export interface SlotSubprogramOptions extends DSLExecutionOptions {
    /** Optional slot subset to commit (e.g. multiplayer user's claimed slots). */
    targetSlotIds?: ReadonlySet<string>;
    /**
     * Optional live editor text when `source` is a Host-assembled committed
     * multiplayer snapshot that differs from the local editor buffer; remaps
     * returned UI/LSP coordinates onto `editorSource`.
     */
    editorSource?: string;
    /** Optional graph validator (e.g. Rust `validatePatchGraph`); its errors refuse the patch. */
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
          execution: DSLExecutionResult;
          diff: PatchUpdateDiff;
          diagnostics: readonly ShorelineDiagnostic[];
          /** The validated merge; committing `plan.nextCommitted` records what `execution` plays. */
          plan: SlotMergePlan;
          tree: PatchDocumentTree;
          /** Remap UI/LSP coordinates on `execution` onto a live `editorSource` that differs from `source`. */
          remapForEditor: (editorSource: string) => void;
      }
    | {
          status: 'refused';
          /** Diagnostics that caused the refusal, in `source` coordinates; empty when `errors` say why. */
          diagnostics: readonly ShorelineDiagnostic[];
          /** Errors that caused the refusal, their lines in `source`. */
          errors: readonly string[];
          /** The patch the graph validator refused, and why, when it did. */
          rejected?: {
              execution: DSLExecutionResult;
              errors: readonly ValidationError[];
          };
          tree: PatchDocumentTree;
      }
    | {
          status: 'unavailable';
          reason: string;
      };

export type SlotsRefused = Extract<SlotSubprogramResult, { status: 'refused' }>;
