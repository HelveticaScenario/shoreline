import { LineIndex, type ShorelineDiagnostic } from '@shoreline/lang';
import { lineSuffix } from './captureSourceLocation';

/** Errors whose text runs to the end of the patch, wherever it was meant to end. */
const RUNS_TO_END = /^Unterminated (?:comment|template)/;

/** The error a refused patch throws: the first of `diagnostics` in its text. */
export function patchRefusal(
    source: string,
    diagnostics: readonly ShorelineDiagnostic[],
): Error {
    const { end, message, start } = diagnostics.reduce((first, d) =>
        d.start < first.start ? d : first,
    );
    // A run's error shows no underline, so it names the text it is about.
    const named =
        message === 'Unexpected token'
            ? `${message} \`${source.slice(start, end)}\``
            : message;
    const place = RUNS_TO_END.test(message)
        ? undefined
        : { line: new LineIndex(source).positionAt(start).line + 1 };
    return new Error(`DSL execution error: ${named}${lineSuffix(place)}`);
}
