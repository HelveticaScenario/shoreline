import {
    loweredSpanToPatch,
    type LoweredSlotsResult,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { errorSourceLocation, lineSuffix } from '../captureSourceLocation';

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

/**
 * A transpiler diagnostic, whose offsets are in `lowered.code`, at the patch
 * text it comes from. Generated text outside a track stands for the patch text
 * it comes before.
 */
export function toPatchDiagnostic(
    diag: ShorelineDiagnostic,
    lowered: LoweredSlotsResult,
): ShorelineDiagnostic {
    return {
        ...diag,
        ...loweredSpanToPatch(lowered, diag, lowered.tree.source.length),
    };
}
