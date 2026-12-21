import type { CompiledPatch, LoweredSlotsResult } from '@shoreline/lang';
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
