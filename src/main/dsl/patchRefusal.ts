import {
    LineIndex,
    type ShorelineDiagnostic,
    type SourceSpan,
} from '@shoreline/lang';
import { lineSuffix } from './captureSourceLocation';

/** Errors whose text runs to the end of the patch, wherever it was meant to end. */
const RUNS_TO_END = /^Unterminated (?:comment|template)/;

/**
 * The error a refused patch throws: the first of `diagnostics` in its text.
 * `suffixAt` names the line of its place, that in `source` unless given.
 */
export function patchRefusal(
    source: string,
    diagnostics: readonly ShorelineDiagnostic[],
    suffixAt = ({ start }: SourceSpan) =>
        lineSuffix({ line: new LineIndex(source).positionAt(start).line + 1 }),
): Error {
    const { end, message, start } = diagnostics.reduce((first, d) =>
        d.start < first.start ? d : first,
    );
    // A run's error shows no underline, so it names the text it is about.
    const named =
        message === 'Unexpected token'
            ? `${message} \`${source.slice(start, end)}\``
            : message;
    const place = RUNS_TO_END.test(message) ? '' : suffixAt({ end, start });
    return new Error(`DSL execution error: ${named}${place}`);
}
