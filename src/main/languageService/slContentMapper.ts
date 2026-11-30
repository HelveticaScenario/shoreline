/**
 * The TypeScript content mapper for patches, run by the language server as
 * the app itself started with the content-mapper switch. It hands TypeScript
 * the patch's lowering (lowerPatch.ts), the text the patch also runs as, and
 * maps it back onto the patch. Each track name declared after the body maps
 * onto the name inside its label, and each group suffix onto a reference to
 * its group's track, so hover, definition, references and rename asked on a
 * label reach the declaration and come back as positions in the patch. A
 * `$'…'`, which means a pattern but is no TypeScript, reads as `` $`…` ``,
 * with a diagnostic saying so.
 */
import ts from 'typescript';
import {
    DOLLAR_QUOTE_CODE,
    type DollarQuote,
    dollarQuoteMessage,
    findDollarQuotes,
    templateBody,
} from '../../shared/dsl/dollarQuotes';
import type { InlineBinding } from '../../shared/dsl/inlineBindings';
import { type LoweredPatch, lowerPatch } from '../../shared/dsl/lowerPatch';
import { JsonRpcConnection } from './jsonRpc';

const Feature = {
    Hover: 1,
    Definition: 8,
    TypeDefinition: 16,
    References: 64,
    DocumentHighlights: 128,
    Rename: 256,
    Formatting: 2048,
    SemanticTokens: 8192,
    SelectionRanges: 32768,
    DocumentSymbols: 262144,
    All: 1048575,
} as const;

/** What a declared track name answers for the label's name. */
const NAME =
    Feature.Hover |
    Feature.Definition |
    Feature.TypeDefinition |
    Feature.References |
    Feature.DocumentHighlights |
    Feature.Rename |
    Feature.DocumentSymbols;
/** What the label's own text keeps where a declaration answers for it. */
const LABEL_TEXT =
    Feature.Formatting | Feature.SemanticTokens | Feature.SelectionRanges;
const VERBATIM = 0;
const REWRITTEN = 1;
const IGNORE = 0;

type Mapping = [
    virtualStart: number,
    virtualLength: number,
    originalStart: number,
    originalLength: number,
    kind: number,
    features?: number,
];

/**
 * `source` with each `$'…'` written as the template literal it means, so
 * what is chained on it is checked as a pattern's. Quotes trade for
 * backticks in place, so no offset moves; a body that would read differently
 * as a template stays as written.
 */
function asTemplates(source: string, quotes: readonly DollarQuote[]): string {
    let written = source;
    for (const { start, end, body } of quotes) {
        if (templateBody(body) === body) {
            written = `${written.slice(0, start + 1)}\`${body}\`${written.slice(end)}`;
        }
    }
    return written;
}

/** The inline-binding diagnostic's code; outside TypeScript's own range. */
const INLINE_BINDING_CODE = 90003;

/** The track label diagnostic's code, as the mapper reports it. */
const TRACK_LABEL_MAPPER_CODE = 1;

/**
 * `source` lowered, its quotes first read as templates, with each `$'…'` it
 * has.
 */
function lowerQuoted(source: string): {
    lowered: LoweredPatch;
    quotes: DollarQuote[];
} {
    const file = ts.createSourceFile(
        'patch.ts',
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    const quotes = findDollarQuotes(ts, file);
    return { lowered: lowerPatch(ts, asTemplates(source, quotes)), quotes };
}

/** The TypeScript `lowered` is, mapped back onto `source`. */
function mapLowered(
    source: string,
    lowered: LoweredPatch,
    quotes: readonly DollarQuote[],
) {
    const { text } = lowered;
    const mappings: Mapping[] = [];
    const map = (
        start: number,
        length: number,
        original: number,
        kind: number,
        features: number,
    ) => {
        mappings.push(
            features === Feature.All
                ? [start, length, original, length, kind]
                : [start, length, original, length, kind, features],
        );
    };
    // The characters the quotes change are mapped one by one, as what they
    // stand in for rather than copies of it.
    const copy = (
        start: number,
        length: number,
        original: number,
        features: number,
    ) => {
        let from = 0;
        for (let i = 0; i < length; i++) {
            if (text[start + i] !== source[original + i]) {
                if (i > from) {
                    map(
                        start + from,
                        i - from,
                        original + from,
                        VERBATIM,
                        features,
                    );
                }
                map(start + i, 1, original + i, REWRITTEN, features);
                from = i + 1;
            }
        }
        if (length > from) {
            map(
                start + from,
                length - from,
                original + from,
                VERBATIM,
                features,
            );
        }
    };
    // A label is no name of TypeScript's: only its formatting and coloring
    // read it in the body, and the declarations answer for its names.
    const labels = lowered.tracks.map((t) => [t.labelStart, t.labelEnd]);
    for (const segment of lowered.segments) {
        if (segment.source === null) {
            continue;
        }
        if (segment.start >= lowered.bodyLength) {
            copy(segment.start, segment.length, segment.source, NAME);
            continue;
        }
        // Split at each label's edges.
        const end = segment.source + segment.length;
        const cuts = new Set([segment.source, end]);
        for (const [start, stop] of labels) {
            for (const at of [start, stop]) {
                if (at > segment.source && at < end) {
                    cuts.add(at);
                }
            }
        }
        const points = [...cuts].sort((x, y) => x - y);
        for (let i = 0; i + 1 < points.length; i++) {
            const from = points[i];
            const inLabel = labels.some(
                ([start, stop]) => from >= start && from < stop,
            );
            copy(
                segment.start + from - segment.source,
                points[i + 1] - from,
                from,
                inLabel ? LABEL_TEXT : Feature.All,
            );
        }
    }

    return {
        diagnostics: [
            ...lowered.errors.map((error) => ({
                code:
                    error.kind === 'binding'
                        ? INLINE_BINDING_CODE
                        : TRACK_LABEL_MAPPER_CODE,
                length: error.end - error.start,
                messageText: error.message,
                start: error.start,
            })),
            ...quotes.map((quote) => ({
                code: DOLLAR_QUOTE_CODE,
                length: quote.end - quote.start,
                messageText: dollarQuoteMessage(quote, source),
                start: quote.start,
            })),
        ],
        // The declarations repeat each track's expression, whose errors the
        // body's own copy already reports.
        ...(text.length > lowered.bodyLength
            ? {
                  diagnosticDirectives: {
                      directives: [
                          [0, 0, lowered.bodyLength, text.length, IGNORE],
                      ],
                      unusedExpectDirectiveDiagnostics: [],
                  },
              }
            : {}),
        extension: '.mts',
        mappings,
        text,
    };
}

/** The TypeScript `source` reads as, mapped back onto `source`. */
export function mapPatch(source: string) {
    const { lowered, quotes } = lowerQuoted(source);
    return mapLowered(source, lowered, quotes);
}

/** The TypeScript the server checks for a patch, and its offsets read back. */
export interface PatchReading {
    text: string;
    /** The patch offset `offset` in `text` copies, or null for written text. */
    toPatch(offset: number): number | null;
    /** The patch itself. */
    source: string;
    bindings: InlineBinding[];
}

export function patchReading(source: string): PatchReading {
    const { lowered, quotes } = lowerQuoted(source);
    const { mappings, text } = mapLowered(source, lowered, quotes);
    const ordered = [...mappings].sort((a, b) => a[0] - b[0]);
    return {
        bindings: lowered.bindings,
        source,
        text,
        toPatch(offset) {
            let low = 0;
            let high = ordered.length - 1;
            while (low <= high) {
                const mid = (low + high) >> 1;
                const [start, length, original] = ordered[mid];
                if (offset < start) {
                    high = mid - 1;
                } else if (offset >= start + length) {
                    low = mid + 1;
                } else {
                    return original + offset - start;
                }
            }
            return null;
        },
    };
}
/** Answers the language server over stdio until it closes stdin. */
export function runContentMapper(exit: (code: number) => void): void {
    process.stdin.on('close', () => exit(0));
    const connection = new JsonRpcConnection(process.stdin, process.stdout);
    connection.onRequest((method, params) => {
        switch (method) {
            case 'initialize':
                return {
                    diagnosticSource: 'shoreline',
                    positionEncoding: 'utf-16',
                };
            case 'openProject':
                return {};
            case 'transform':
                return mapPatch((params as { content: string }).content);
            default:
                return null;
        }
    });
}
