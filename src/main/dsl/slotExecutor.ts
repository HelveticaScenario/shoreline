import type { ModuleSchema } from '@modular/core';
import {
    analysePatch,
    compiledPatch,
    lowerSlotsForRuntime,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { executePatchScript, type DSLExecutionResult } from './executor';
import {
    assembleCommittedSource,
    assembledSlotRanges,
    type SlotRegistry,
} from './slotRegistry';
import { errorPlaces } from './slots/errorPlaces';
import {
    editorTreeOf,
    remapLocations,
    treeFrame,
    type LocationFrame,
} from './slots/locationRemap';
import { validationMessage } from './slots/slotErrors';
import { refusedResult, succeededResult } from './slots/slotResults';
import type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './slots/slotSubprogramTypes';

export type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './slots/slotSubprogramTypes';

/**
 * Compiles and executes a patch as a whole: any syntax, validation, runtime
 * or engine graph error refuses it, and nothing of it commits. With
 * `targetSlotIds` the program is the committed patch with only those slots
 * taken from `source`, so edits to other slots, broken or not, never reach
 * it, nor do types, which run nothing. Errors name lines of `editorSource`,
 * or of `source` without one.
 */
export async function executeSlotSubprograms(
    source: string,
    schemas: ModuleSchema[],
    registry: SlotRegistry,
    transpiler: SlotSubprogramTranspiler,
    options: SlotSubprogramOptions = {},
): Promise<SlotSubprogramResult> {
    const { editorSource = source, targetSlotIds } = options;
    const live = analysePatch(source, schemas);
    const { tree } = live;
    const plan = registry.planMerge(tree, targetSlotIds);
    if (plan.orderedCommitted.length === 0 && !plan.isComplete) {
        return refusedResult(tree, [], live.diagnostics);
    }

    const candidate = targetSlotIds
        ? analysePatch(assembleCommittedSource(plan.orderedCommitted), schemas)
        : live;
    const frame: LocationFrame = targetSlotIds
        ? {
              ranges: assembledSlotRanges(plan.orderedCommitted),
              slots: plan.orderedCommitted,
              text: candidate.tree.source,
          }
        : treeFrame(tree);
    const places = () =>
        errorPlaces(
            frame,
            editorSource === source ? tree : editorTreeOf(editorSource),
        );
    const refuseWith = (diagnostics: readonly ShorelineDiagnostic[]) =>
        frame.text === source && editorSource === source
            ? refusedResult(tree, [], diagnostics)
            : refusedResult(
                  tree,
                  diagnostics.map((d) => d.message + places().suffixAt(d)),
                  [],
              );

    if (candidate.diagnostics.length > 0) {
        return refuseWith(candidate.diagnostics);
    }

    const lowered = lowerSlotsForRuntime(candidate.tree);
    const result = compiledPatch(
        lowered,
        candidate.runTable,
        await transpiler.transpile(lowered.code),
    );
    if (result.status === 'unavailable') {
        return result;
    }
    if (result.status === 'refused') {
        return refuseWith(result.diagnostics);
    }

    let execution: DSLExecutionResult;
    try {
        execution = executePatchScript(result.compiled, schemas, options);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return refusedResult(tree, [places().inMessage(message)], []);
    }

    const validationErrors = options.validatePatch
        ? options.validatePatch(execution.patch)
        : [];
    if (validationErrors.length > 0) {
        const messages = validationErrors.map((error) => {
            const at =
                error.moduleId === undefined
                    ? undefined
                    : execution.sourceLocationMap.get(error.moduleId)?.offset;
            return (
                validationMessage(error) +
                (at === undefined
                    ? ''
                    : places().suffixAt({ end: at, start: at }))
            );
        });
        return refusedResult(tree, messages, [], {
            errors: validationErrors,
            execution,
        });
    }
    if (targetSlotIds) {
        remapLocations(execution, frame, tree);
    }

    return succeededResult(
        { options, registry, tree },
        plan,
        execution,
        treeFrame(tree),
    );
}
