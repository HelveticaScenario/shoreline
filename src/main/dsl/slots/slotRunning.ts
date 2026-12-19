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

/** A slot runner and the slot it is running. */
export interface IsolatingSlotRunner {
    readonly hook: SlotRunnerHook;
    /**
     * The slot whose text was running when the script stopped, which is the
     * slot a script timeout interrupted, or null between slots.
     */
    running(): string | null;
}

/**
 * A slot runner that skips any slot whose hard dependency failed and records
 * a slot that throws in `failed`, passing its message to `onError`.
 */
export function isolatingSlotRunner(
    failed: Set<string>,
    onError: (slotId: string, message: string) => void,
): IsolatingSlotRunner {
    let running: string | null = null;
    // A script timeout terminates the run without unwinding through `catch`
    // or `finally`, so `running` keeps the slot it interrupted.
    const hook: SlotRunnerHook = (slotId, _kind, hardDeps, fn) => {
        if (hardDeps.some((dep) => failed.has(dep))) {
            failed.add(slotId);
            return;
        }
        running = slotId;
        try {
            fn();
        } catch (err) {
            failed.add(slotId);
            onError(slotId, formatSlotError(err));
        }
        running = null;
    };
    return { hook, running: () => running };
}

/** Whether `error` is the script timeout `executePatchScript` reports. */
export function isScriptTimeout(error: unknown): boolean {
    const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
    return cause?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
}
