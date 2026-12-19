import type { ApplyPatchError } from '@modular/core';
import type { DSLExecuteResult } from '../shared/ipcTypes';
import type { DSLExecutionResult } from './dsl/executor';
import type { SlotSubprogramResult } from './dsl/slotExecutor';

/** What the engine made of a run's patch. */
export interface EngineOutcome {
    errors: ApplyPatchError[];
    moduleIdRemap: Record<string, string>;
    queued: boolean;
    updateId: number;
}

/** The renderer's result of `run` and its engine `outcome`, with `sub`'s slot outcome when it ran slot by slot. */
export function executeResultOf(
    run: DSLExecutionResult,
    outcome: EngineOutcome,
    sub?: Extract<SlotSubprogramResult, { status: 'ok' }>,
): DSLExecuteResult {
    return {
        appliedPatch: run.patch,
        buttons: run.buttons,
        callEndLines: run.callEndLines,
        eqPanels: run.eqPanels,
        errors: outcome.errors,
        interpolationResolutions: run.interpolationResolutions,
        keyframesPanels: run.keyframesPanels,
        moduleIdRemap: outcome.moduleIdRemap,
        pianorolls: run.pianorolls,
        queued: outcome.queued,
        sliders: run.sliders,
        sourceLocationMap: Object.fromEntries(run.sourceLocationMap),
        success: outcome.errors.length === 0,
        updateId: outcome.updateId,
        videoPreviews: run.videoPreviews,
        ...(sub && {
            partial: sub.partial,
            slotDiff: sub.diff,
            slotErrors: sub.slotErrors,
            slotStatuses: sub.slotStatuses,
        }),
    };
}
