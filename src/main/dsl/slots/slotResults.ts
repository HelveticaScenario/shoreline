import type { PatchDocumentTree, ShorelineDiagnostic } from '@shoreline/lang';
import type { DSLExecutionResult } from '../executor';
import type { SlotMergePlan, SlotRegistry } from '../slotRegistry';
import {
    editorTreeOf,
    remapLocations,
    treeFrame,
    type LocationFrame,
} from './locationRemap';
import type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotsRefused,
} from './slotSubprogramTypes';

/** The refusal of a run of `tree`, for `errors` or `diagnostics`. */
export function refusedResult(
    tree: PatchDocumentTree,
    errors: readonly string[],
    diagnostics: readonly ShorelineDiagnostic[],
    rejected?: SlotsRefused['rejected'],
): SlotsRefused {
    return {
        diagnostics,
        errors,
        ...(rejected && { rejected }),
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
        plan,
        remapForEditor,
        status: 'ok',
        tree: run.tree,
    };
}
