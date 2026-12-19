import type { CompiledPatch, LoweredSlotsResult } from '@shoreline/lang';
import type { SlotRunnerHook } from '../trackLabelRuntime';
import { formatSlotError } from './slotErrors';
import type { SlotTranspileResult } from './slotSubprogramTypes';

/** The compiled form of a lowered slot program, ready for `executePatchScript`. */
export function compiledSlotPatch(
    source: string,
    lowered: LoweredSlotsResult,
    emitted: SlotTranspileResult,
    runTable: CompiledPatch['runTable'],
): CompiledPatch {
    return {
        jsCode: emitted.jsCode,
        loweredCode: lowered.code,
        runTable,
        segments: lowered.segments,
        source,
        sourceMapText: emitted.sourceMapText,
        trackCallSpans: lowered.trackCallSpans,
    };
}

/**
 * A slot runner that skips any slot whose hard dependency failed and records
 * a slot that throws in `failed`, passing its message to `onError`.
 */
export function isolatingSlotRunner(
    failed: Set<string>,
    onError: (slotId: string, message: string) => void,
): SlotRunnerHook {
    return (slotId, _kind, hardDeps, fn) => {
        if (hardDeps.some((dep) => failed.has(dep))) {
            failed.add(slotId);
            return;
        }
        try {
            fn();
        } catch (err) {
            failed.add(slotId);
            onError(slotId, formatSlotError(err));
        }
    };
}
