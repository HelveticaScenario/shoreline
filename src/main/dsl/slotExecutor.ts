import type { ModuleSchema } from '@modular/core';
import {
    buildPatchDocumentTree,
    buildRunTable,
    LineIndex,
    lowerSlotsForRuntime,
    parseShoreline,
    unrunnableForms,
    type PatchDocumentTree,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { executePatchScript, type DSLExecutionResult } from './executor';
import {
    assembleCommittedSource,
    assembledSlotRanges,
    type SlotRegistry,
} from './slotRegistry';
import {
    remapLocations,
    treeFrame,
    type LocationFrame,
} from './slots/locationRemap';
import { buildOffsetMapper } from './slots/offsetMapper';
import { lineSuffix } from './captureSourceLocation';
import { formatSlotError, toPatchDiagnostic } from './slots/slotErrors';
import { attachPatchSlots, validationMessage } from './slots/slotOwnership';
import type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './slots/slotSubprogramTypes';
import { refusedResult, succeededResult } from './slots/slotResults';
import { compiledSlotPatch } from './slots/slotRunning';

export type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
    SlotTranspileResult,
} from './slots/slotSubprogramTypes';

/** `source` parsed into its slot tree, with the static diagnostics it carries. */
function analyse(source: string, schemas: ModuleSchema[]) {
    const parsed = parseShoreline(source, { recover: true });
    const runTable = buildRunTable(parsed, schemas);
    const extraDiagnostics = [
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    const tree = buildPatchDocumentTree(parsed, { extraDiagnostics });
    const invalid = tree.slots.some(
        (s) => s.kind !== 'type' && s.validity !== 'valid',
    );
    return {
        diagnostics: [...tree.validation.diagnostics, ...extraDiagnostics],
        invalid,
        runTable,
        tree,
    };
}

/**
 * Rewrites the `line N` references of `message`, which name lines of the
 * candidate program in `frame`, to the lines of the same text in `tree`.
 */
function messageOnEditorLines(
    message: string,
    frame: LocationFrame,
    tree: PatchDocumentTree,
): string {
    if (frame.text === tree.source) {
        return message;
    }
    const { mapOffset } = buildOffsetMapper(frame, tree);
    const fromLines = new LineIndex(frame.text);
    const toLines = new LineIndex(tree.source);
    return message.replace(
        /(\bat line |\(line )(\d+)/g,
        (whole, prefix: string, line: string) => {
            const offset = fromLines.offsetAt(Number(line) - 1, 0);
            const mapped = mapOffset(offset);
            return mapped === null
                ? whole
                : `${prefix}${toLines.positionAt(mapped).line + 1}`;
        },
    );
}

/**
 * Compiles and executes a patch as a whole: any syntax, validation, runtime
 * or engine graph error refuses it, and nothing of it commits. With
 * `targetSlotIds` the program is the committed patch with only those slots
 * taken from `source`, so edits to other slots, broken or not, never reach it.
 */
export async function executeSlotSubprograms(
    source: string,
    schemas: ModuleSchema[],
    registry: SlotRegistry,
    transpiler: SlotSubprogramTranspiler,
    options: SlotSubprogramOptions = {},
): Promise<SlotSubprogramResult> {
    const live = analyse(source, schemas);
    const { tree } = live;
    const plan = registry.planMerge(tree, options.targetSlotIds);

    const candidate = plan.isComplete
        ? live
        : analyse(assembleCommittedSource(plan.orderedCommitted), schemas);
    const frame: LocationFrame = plan.isComplete
        ? treeFrame(tree)
        : {
              ranges: assembledSlotRanges(plan.orderedCommitted),
              slots: plan.orderedCommitted,
              text: candidate.tree.source,
          };
    const onEditor = (message: string) =>
        messageOnEditorLines(message, frame, tree);
    const refuseWith = (diagnostics: readonly ShorelineDiagnostic[]) =>
        plan.isComplete
            ? refusedResult(tree, [], diagnostics)
            : refusedResult(
                  tree,
                  diagnostics.map((d) =>
                      onEditor(
                          `${d.message} (line ${new LineIndex(frame.text).positionAt(d.start).line + 1})`,
                      ),
                  ),
                  [],
              );

    if (candidate.invalid) {
        return refuseWith(candidate.diagnostics);
    }
    if (plan.orderedCommitted.length === 0 && !plan.isComplete) {
        return refusedResult(tree, [], live.diagnostics);
    }

    const lowered = lowerSlotsForRuntime(candidate.tree);
    const emitted = await transpiler.transpile(lowered.code);
    if (emitted.status === 'unavailable') {
        return emitted;
    }
    if (emitted.status === 'refused') {
        return refuseWith(
            emitted.diagnostics.map((d) => toPatchDiagnostic(d, lowered)),
        );
    }

    let execution: DSLExecutionResult;
    try {
        execution = executePatchScript(
            compiledSlotPatch(
                candidate.tree.source,
                lowered,
                emitted,
                candidate.runTable,
            ),
            schemas,
            options,
        );
    } catch (err) {
        return refusedResult(tree, [onEditor(formatSlotError(err))], []);
    }

    attachPatchSlots(execution, plan.orderedCommitted, frame.ranges);
    const validationErrors = options.validatePatch
        ? options.validatePatch(execution.patch)
        : [];
    if (!plan.isComplete) {
        remapLocations(execution, frame, tree);
    }
    if (validationErrors.length > 0) {
        return refusedResult(
            tree,
            validationErrors.map(
                (e) =>
                    validationMessage(e) +
                    lineSuffix(
                        e.moduleId === undefined
                            ? undefined
                            : execution.sourceLocationMap.get(e.moduleId),
                    ),
            ),
            [],
            { errors: validationErrors, execution },
        );
    }

    return succeededResult(
        { diagnostics: live.diagnostics, options, registry, tree },
        plan,
        execution,
        treeFrame(tree),
    );
}
