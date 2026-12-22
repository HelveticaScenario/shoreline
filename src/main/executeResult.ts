import type { ApplyPatchError } from '@modular/core';
import type { DSLExecuteResult, StepLocations } from '../shared/ipcTypes';
import type { DSLExecutionResult } from './dsl/executor';
import { ARGUMENT_SPANS_KEY, type ArgumentSpans } from './dsl/factories';
import type { SlotSubprogramResult } from './dsl/slotExecutor';

/** What the engine made of a run's patch. */
export interface EngineOutcome {
    errors: ApplyPatchError[];
    moduleIdRemap: Record<string, string>;
    queued: boolean;
    /** Absent when the patch never reached the engine. */
    updateId?: number;
}

/** Where the literals `run` gives its modules are, which patterns play from. */
function stepLocationsOf(run: DSLExecutionResult): StepLocations {
    return {
        interpolations: run.interpolationResolutions,
        literals: Object.fromEntries(
            run.patch.modules.flatMap(({ id, params }) => {
                const spans = (
                    params as { [ARGUMENT_SPANS_KEY]?: ArgumentSpans }
                )[ARGUMENT_SPANS_KEY];
                return spans ? [[id, spans]] : [];
            }),
        ),
        source: run.locatedIn,
    };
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
        keyframesPanels: run.keyframesPanels,
        moduleIdRemap: outcome.moduleIdRemap,
        pianorolls: run.pianorolls,
        queued: outcome.queued,
        sliders: run.sliders,
        sourceLocationMap: Object.fromEntries(run.sourceLocationMap),
        stepLocations: stepLocationsOf(run),
        success: outcome.errors.length === 0,
        updateId: outcome.updateId,
        videoPreviews: run.videoPreviews,
        ...(sub && { slotDiff: sub.diff }),
    };
}
