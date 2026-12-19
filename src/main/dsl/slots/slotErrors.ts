import {
    loweredToPatch,
    type LoweredSlotsResult,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { errorSourceLocation, lineSuffix } from '../captureSourceLocation';
import type { SlotStatusEntry } from '../slotRegistry';
import type { SlotError } from '../../../shared/dsl/slotTypes';

const DSL_LINE_TEXT = /\bat line \d+|\(line \d+\)/;

export function formatSlotError(error: unknown): string {
    const message =
        typeof error === 'object' &&
        error !== null &&
        typeof (error as { message?: unknown }).message === 'string'
            ? (error as { message: string }).message
            : String(error);
    return DSL_LINE_TEXT.test(message)
        ? message
        : message + lineSuffix(errorSourceLocation(error));
}

export function collectSlotErrors(
    statuses: readonly SlotStatusEntry[],
): SlotError[] {
    const out: SlotError[] = [];
    for (const entry of statuses) {
        if (entry.reason && entry.reason !== 'unclaimed') {
            out.push({
                message: entry.message ?? entry.reason,
                name: entry.name,
                slotId: entry.id,
            });
        }
    }
    return out;
}

export function patchError(message: string, slotId = 'patch'): SlotError {
    return { message, name: null, slotId };
}

/**
 * A transpiler diagnostic, whose offsets are in `lowered.code`, at the patch
 * text it comes from. Generated text outside a track stands for the patch text
 * it comes before.
 */
export function toPatchDiagnostic(
    diag: ShorelineDiagnostic,
    lowered: LoweredSlotsResult,
): ShorelineDiagnostic {
    const offset = (at: number) =>
        loweredToPatch(lowered.spanMap, lowered.trackCallSpans, at) ??
        lowered.segments.find((s) => s.virtualStart >= at)?.originalStart ??
        lowered.tree.source.length;
    const start = offset(diag.start);
    const last = offset(Math.max(diag.start, diag.end - 1));
    return { ...diag, end: Math.max(start, last + 1), start };
}
