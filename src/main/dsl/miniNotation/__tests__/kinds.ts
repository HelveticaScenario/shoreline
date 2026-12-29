import type {
    ParsedPatternPayload,
    PatternArgumentPayload,
    PatternPayload,
} from '../index';

/** Whether `value` is the wire payload of a pattern of kind `kind`. */
export function isKind<K extends PatternPayload['__kind']>(
    value: unknown,
    kind: K,
): value is Extract<PatternPayload, { __kind: K }> {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as { __kind?: unknown }).__kind === kind
    );
}

/** The mini-notation source `argument` holds; throws for any other argument. */
export function parsedSource(
    argument: number | PatternArgumentPayload,
): ParsedPatternPayload {
    if (typeof argument === 'number' || !('source' in argument)) {
        throw new Error('expected a parsed mini-notation source');
    }
    return argument;
}
