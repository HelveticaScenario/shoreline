import type { PatchDocumentTree, ShorelineDiagnostic } from '@shoreline/lang';
import type { DSLExecutionResult } from '../executor';
import type { SlotMergePlan, SlotRegistry } from '../slotRegistry';
import type { SlotError } from '../../../shared/dsl/slotTypes';
import {
    editorTreeOf,
    remapLocations,
    treeFrame,
    type LocationFrame,
} from './locationRemap';
import { collectSlotErrors } from './slotErrors';
import type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotsRefused,
} from './slotSubprogramTypes';

/** The refusal of a run of `tree` whose merge is `plan`. */
export function refusedResult(
    tree: PatchDocumentTree,
    plan: SlotMergePlan,
    extraErrors: readonly SlotError[],
    diagnostics: readonly ShorelineDiagnostic[],
): SlotsRefused {
    return {
        diagnostics,
        diff: plan.diff,
        slotErrors: [...collectSlotErrors(plan.slotStatuses), ...extraErrors],
        slotStatuses: plan.slotStatuses,
        status: 'refused',
        tree,
    };
}

/**
 * The success of a run of `run.tree` whose merge is `plan`, committing it
 * into `run.registry` unless `autoCommit` is false. `execution`'s locations
 * are in `sourceFrame`, and move onto `editorSource` when one is given.
 */
export function succeededResult(
    run: {
        diagnostics: readonly ShorelineDiagnostic[];
        options: SlotSubprogramOptions;
        registry: SlotRegistry;
        tree: PatchDocumentTree;
    },
    plan: SlotMergePlan,
    execution: DSLExecutionResult,
    sourceFrame: LocationFrame,
): SlotSubprogramResult {
    const { options } = run;
    if (options.autoCommit !== false) {
        run.registry.commit(plan.nextCommitted);
    }
    let frame = sourceFrame;
    const remapForEditor = (editorSource: string) => {
        if (editorSource === frame.text) {
            return;
        }
        const editorTree = editorTreeOf(editorSource);
        remapLocations(execution, frame, editorTree);
        frame = treeFrame(editorTree);
    };
    if (options.editorSource !== undefined) {
        remapForEditor(options.editorSource);
    }
    return {
        diagnostics: run.diagnostics,
        diff: plan.diff,
        execution,
        partial: !plan.isComplete,
        plan,
        remapForEditor,
        slotErrors: collectSlotErrors(plan.slotStatuses),
        slotStatuses: plan.slotStatuses,
        status: 'ok',
        tree: run.tree,
    };
}
