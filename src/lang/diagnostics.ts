import type { ShorelineDiagnostic, SourceSpan } from './ast';

export const DIAGNOSTIC_CODES = {
    SYNTAX: 'SL1000',
    PATTERN_QUOTE: 'SL1001',
    TRACK_LABEL: 'SL1002',
    INLINE_BINDING: 'SL1003',
    PATCH_SYNTAX: 'SL1004',
    CONTROL: 'SL1005',
    GENERATED_NAME: 'SL1006',
    WHOLE_BINDING: 'SL1007',
    TRACK_CALL: 'SL1008',
    VIDEO: 'SL1009',
    FAILED_CHECK: 'SL2000',
    TAKEN_NAME: 'SL2001',
    SOLOED_BUS: 'SL2002',
    GROUPED_BUS: 'SL2003',
    NOT_A_GROUP: 'SL2004',
} as const;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;

export function diagnostic(
    code: DiagnosticCode,
    { end, start }: SourceSpan,
    message: string,
): ShorelineDiagnostic {
    return { code: DIAGNOSTIC_CODES[code], end, message, start };
}

/** The first of `errors` that is not, or is once more than, in `known`. */
export function firstNewError<E>(
    known: readonly string[],
    errors: readonly E[],
    keyOf: (error: E) => string,
): E | undefined {
    const left = [...known];
    return errors.find((error) => {
        const at = left.indexOf(keyOf(error));
        if (at >= 0) {
            left.splice(at, 1);
        }
        return at < 0;
    });
}
