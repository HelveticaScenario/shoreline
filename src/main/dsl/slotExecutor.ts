import type { ModuleSchema } from '@modular/core';
import {
    buildPatchDocumentTree,
    buildRunTable,
    isTrackSlotKind,
    lowerSlotsForRuntime,
    parseShoreline,
    unrunnableForms,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { executePatchScript, type DSLExecutionResult } from './executor';
import {
    assembleCommittedSource,
    assembledSlotRanges,
    type SlotMergePlan,
    type SlotRegistry,
} from './slotRegistry';
import {
    remapLocations,
    treeFrame,
    type LocationFrame,
} from './slots/locationRemap';
import {
    formatSlotError,
    patchError,
    toPatchDiagnostic,
} from './slots/slotErrors';
import {
    attachPatchSlots,
    attributeValidationErrors,
    slotIdAtOffset,
    validationMessage,
} from './slots/slotOwnership';
import type {
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './slots/slotSubprogramTypes';
import { refusedResult, succeededResult } from './slots/slotResults';
import {
    compiledSlotPatch,
    isolatingSlotRunner,
    isScriptTimeout,
} from './slots/slotRunning';
import type { SlotError } from '../../shared/dsl/slotTypes';

export type {
    SlotError,
    SlotSubprogramOptions,
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
    SlotTranspileResult,
} from './slots/slotSubprogramTypes';

/**
 * Compiles and executes a patch using sub-program slot isolation:
 * - Syntax, validation, runtime, and Rust graph errors in one slot (and its
 *   hard `const` dependents) hold last-good audio via `registry` while
 *   unrelated tracks update live.
 * - Editing a `const` updates all valid dependents atomically and blocks if any
 *   dependent has errors.
 * - Deleting an upstream `const` or track still referenced by a `StaleRunning`
 *   slot pins its last-good snapshot until dependents update without it.
 * - A held snapshot that no longer runs (a missing asset, say) becomes a hole,
 *   and the rest of the update goes ahead.
 */
export async function executeSlotSubprograms(
    source: string,
    schemas: ModuleSchema[],
    registry: SlotRegistry,
    transpiler: SlotSubprogramTranspiler,
    options: SlotSubprogramOptions = {},
): Promise<SlotSubprogramResult> {
    const parsed = parseShoreline(source, { recover: true });
    const runTable = buildRunTable(parsed, schemas);
    const extraDiagnostics = [
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    const tree = buildPatchDocumentTree(parsed, { extraDiagnostics });
    const allStaticDiagnostics: ShorelineDiagnostic[] = [
        ...tree.validation.diagnostics,
        ...extraDiagnostics,
    ];

    const runtimeSlots = tree.slots.filter((s) => s.kind !== 'type');
    const validRuntimeSlots = runtimeSlots.filter(
        (s) => s.validity === 'valid',
    );
    const hasStaticErrors = validRuntimeSlots.length < runtimeSlots.length;
    const isScopedRun = options.targetSlotIds !== undefined;

    const runtimeErrors = new Map<string, string>();
    const failingSnapshots = new Set<string>();
    const planMerge = () =>
        registry.planMerge(
            tree,
            runtimeErrors,
            options.targetSlotIds,
            failingSnapshots,
        );

    const refuse = (
        plan: SlotMergePlan,
        extraErrors: readonly SlotError[] = [],
        diagnostics: readonly ShorelineDiagnostic[] = [],
    ) => refusedResult(tree, plan, extraErrors, diagnostics);

    const succeed = (
        plan: SlotMergePlan,
        execution: DSLExecutionResult,
        sourceFrame: LocationFrame,
    ) =>
        succeededResult(
            { diagnostics: allStaticDiagnostics, options, registry, tree },
            plan,
            execution,
            sourceFrame,
        );

    // 1. Probe valid slots in isolation via `__sl_slot(...)`.
    // When the entire file is statically valid and unscoped, this single pass
    // also serves as the fast-path execution if zero slots fail.
    // Scoped runs skip this probe and execute the merged scoped candidate
    // directly in Step 2 so unclaimed broken slots never poison targeted slots.
    if (validRuntimeSlots.length > 0 && !isScopedRun) {
        const lowered = lowerSlotsForRuntime(tree);
        const emitted = await transpiler.transpile(lowered.code);
        if (emitted.status === 'unavailable') {
            return emitted;
        }
        if (emitted.status === 'refused') {
            // Hold each slot the emit errors fall in and run the rest in Step 2.
            const mapped = emitted.diagnostics.map((d) =>
                toPatchDiagnostic(d, lowered),
            );
            const slotErrors = mapped.map(
                (d) => [tree.slotAtOffset(d.start), d.message] as const,
            );
            if (
                slotErrors.some(([slot]) => !slot || slot.validity !== 'valid')
            ) {
                return refuse(planMerge(), [], mapped);
            }
            for (const [slot, message] of slotErrors) {
                if (slot && !runtimeErrors.has(slot.id)) {
                    runtimeErrors.set(slot.id, message);
                }
            }
        } else {
            const extraTrackNames: string[] = [];
            for (const slot of tree.slots) {
                if (slot.name && isTrackSlotKind(slot.kind)) {
                    extraTrackNames.push(slot.name);
                }
            }

            const compiledProbe = compiledSlotPatch(
                source,
                lowered,
                emitted,
                runTable,
            );

            const failedAtRuntime = new Set<string>();
            const probeRunner = isolatingSlotRunner(
                failedAtRuntime,
                (slotId, message) => runtimeErrors.set(slotId, message),
            );

            try {
                const execution = executePatchScript(compiledProbe, schemas, {
                    ...options,
                    extraTrackNames,
                    skipFinalize: () =>
                        hasStaticErrors || failedAtRuntime.size > 0,
                    slotRunner: probeRunner.hook,
                });

                if (!hasStaticErrors && failedAtRuntime.size === 0) {
                    const plan = planMerge();
                    const frame = treeFrame(tree);
                    attachPatchSlots(
                        execution,
                        plan.orderedCommitted,
                        frame.ranges,
                    );
                    const validationErrors = options.validatePatch
                        ? options.validatePatch(execution.patch)
                        : [];
                    if (validationErrors.length === 0) {
                        return succeed(plan, execution, frame);
                    }
                    // Attribute Rust validation errors to their newly updated slots.
                    const { changed } = attributeValidationErrors(
                        validationErrors,
                        plan,
                        tree,
                        execution.patch,
                    );
                    if (changed.size === 0) {
                        return refuse(
                            plan,
                            validationErrors.map((e) =>
                                patchError(
                                    validationMessage(e),
                                    e.moduleId ?? 'patch',
                                ),
                            ),
                        );
                    }
                    for (const [slotId, msg] of changed) {
                        runtimeErrors.set(slotId, msg);
                    }
                }
            } catch (err) {
                // A timeout holds the slot it interrupted and Step 2 runs the
                // rest. Any other exception outside `__sl_slot` (a track global
                // name collision, a post-script assembly error) refuses.
                const interrupted = probeRunner.running();
                if (interrupted === null || !isScriptTimeout(err)) {
                    return refuse(planMerge(), [
                        patchError(formatSlotError(err)),
                    ]);
                }
                runtimeErrors.set(interrupted, formatSlotError(err));
            }
        }
    }

    // 2. Partial / error-isolated path: merge valid slots with retained
    // last-good snapshots in `registry`, assemble the canonical committed
    // patch program, compile + execute cleanly, and verify with `validatePatch`.
    // Every attempt but the last adds a runtime error or a failing snapshot.
    const maxAttempts = 2 * (runtimeSlots.length + registry.snapshots.size) + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const plan = planMerge();

        if (plan.orderedCommitted.length === 0 && !plan.isComplete) {
            return refuse(plan, [], allStaticDiagnostics);
        }

        // Records that `slotId`'s text failed with `message`: a slot still
        // running its live text is held, and a held snapshot becomes a hole.
        const markFailed = (slotId: string, message: string): boolean => {
            if (!runtimeErrors.has(slotId)) {
                runtimeErrors.set(slotId, message);
                return true;
            }
            if (
                plan.nextCommitted.has(slotId) &&
                !failingSnapshots.has(slotId)
            ) {
                failingSnapshots.add(slotId);
                return true;
            }
            return false;
        };

        const committedSource = assembleCommittedSource(plan.orderedCommitted);
        const assembledFrame: LocationFrame = {
            ranges: assembledSlotRanges(plan.orderedCommitted),
            slots: plan.orderedCommitted,
            text: committedSource,
        };
        const committedParsed = parseShoreline(committedSource, {
            cache: false,
            recover: true,
        });
        const committedTree = buildPatchDocumentTree(committedParsed);
        const committedLowered = lowerSlotsForRuntime(committedTree);
        const committedRunTable = buildRunTable(committedParsed, schemas);
        const committedToOriginalId = new Map<string, string>();
        for (const cs of committedTree.slots) {
            const origId = slotIdAtOffset(assembledFrame.ranges, cs.span.start);
            if (origId) {
                committedToOriginalId.set(cs.id, origId);
            }
        }
        const emitted = await transpiler.transpile(committedLowered.code);
        if (emitted.status === 'unavailable') {
            return emitted;
        }
        if (emitted.status === 'refused') {
            const failures = emitted.diagnostics.map((d) => {
                const { start, message } = toPatchDiagnostic(
                    d,
                    committedLowered,
                );
                return [
                    slotIdAtOffset(assembledFrame.ranges, start),
                    message,
                ] as const;
            });
            let progressed = false;
            for (const [slotId, message] of failures) {
                if (slotId !== null && markFailed(slotId, message)) {
                    progressed = true;
                }
            }
            if (progressed) {
                continue;
            }
            return refuse(
                plan,
                failures.map(([slotId, message]) =>
                    patchError(message, slotId ?? 'patch'),
                ),
            );
        }

        const compiledCommitted = compiledSlotPatch(
            committedSource,
            committedLowered,
            emitted,
            committedRunTable,
        );

        const step2Failed = new Set<string>();
        const step2Errors = new Map<string, string>();
        const originalId = (slotId: string) =>
            committedToOriginalId.get(slotId) ?? slotId;
        const runner = isolatingSlotRunner(step2Failed, (slotId, message) =>
            step2Errors.set(originalId(slotId), message),
        );
        let execution: DSLExecutionResult;
        try {
            execution = executePatchScript(compiledCommitted, schemas, {
                ...options,
                skipFinalize: () => step2Failed.size > 0,
                slotRunner: runner.hook,
            });
        } catch (err) {
            // A timeout fails the slot it interrupted. A post-script assembly
            // error of a newly added or updated slot (bus feedback, an
            // unresolved track tap) refuses safely.
            const interrupted = runner.running();
            if (
                interrupted !== null &&
                isScriptTimeout(err) &&
                markFailed(originalId(interrupted), formatSlotError(err))
            ) {
                continue;
            }
            return refuse(plan, [patchError(formatSlotError(err))]);
        }

        if (step2Errors.size > 0) {
            let progressed = false;
            for (const [slotId, msg] of step2Errors) {
                if (markFailed(slotId, msg)) {
                    progressed = true;
                }
            }
            if (progressed) {
                continue;
            }
            return refuse(
                plan,
                [...step2Errors.entries()].map(([slotId, message]) => ({
                    message,
                    name: tree.byId.get(slotId)?.name ?? null,
                    slotId,
                })),
            );
        }

        attachPatchSlots(
            execution,
            plan.orderedCommitted,
            assembledFrame.ranges,
        );

        const validationErrors = options.validatePatch
            ? options.validatePatch(execution.patch)
            : [];
        if (validationErrors.length === 0) {
            remapLocations(execution, assembledFrame, tree);
            return succeed(plan, execution, treeFrame(tree));
        }

        const { changed, held } = attributeValidationErrors(
            validationErrors,
            plan,
            tree,
            execution.patch,
        );
        let progressed = false;
        for (const [slotId, msg] of changed) {
            runtimeErrors.set(slotId, msg);
            progressed = true;
        }
        for (const slotId of held) {
            if (!failingSnapshots.has(slotId)) {
                failingSnapshots.add(slotId);
                progressed = true;
            }
        }
        if (!progressed) {
            return refuse(
                plan,
                validationErrors.map((e) =>
                    patchError(validationMessage(e), e.moduleId ?? 'patch'),
                ),
            );
        }
    }

    return refuse(planMerge());
}
