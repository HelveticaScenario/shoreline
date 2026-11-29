/**
 * The TypeScript content mapper for patches, run by the language server as
 * the app itself started with the content-mapper switch. A patch is
 * TypeScript except for its track labels, whose names TypeScript does not
 * bind, so the mapper hands TypeScript the patch verbatim followed by one
 * declaration per track:
 *
 *     function __tracks(bass, lead) {
 *         return { bass: (<bass's expression>), lead: (<lead's expression>) };
 *     }
 *     var bass = __trackBinding(__tracks().bass)
 *
 * Each declared name is mapped onto the name inside its label, and each group
 * suffix onto a reference to its group's track, so hover, definition,
 * references and rename asked on a label reach the declaration and come back
 * as positions in the patch. A `$'…'`, which means a pattern but is no
 * TypeScript, reads as `` $`…` ``, with a diagnostic saying so.
 */
import ts from 'typescript';
import { TRACK_BINDING, TRACKS } from '../../shared/dsl/trackLabelBindings';
import {
    DOLLAR_QUOTE_CODE,
    type DollarQuote,
    dollarQuoteMessage,
    findDollarQuotes,
    templateBody,
} from '../../shared/dsl/dollarQuotes';
import {
    type Desugared,
    desugarInlineBindings,
    type InlineBinding,
    PatchOffsets,
} from '../../shared/dsl/inlineBindings';
import { analyzeTrackLabels } from '../../shared/dsl/trackLabels';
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

interface Span {
    start: number;
    end: number;
}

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

/** The mapping of desugared text, as if it were the patch. */
function mapDesugared(source: string) {
    const file = ts.createSourceFile(
        'patch.ts',
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    const { tracks, errors } = analyzeTrackLabels(ts, file);
    const quotes = findDollarQuotes(ts, file);
    const written = asTemplates(source, quotes);
    let text = '';
    const mappings: Mapping[] = [];
    // The characters the written text changes are mapped one by one, as
    // what they stand in for rather than copies of it.
    const changed = new Set<number>();
    for (let i = 0; i < source.length; i++) {
        if (written[i] !== source[i]) {
            changed.add(i);
        }
    }
    const map = (
        start: number,
        end: number,
        kind: number,
        features: number,
    ) => {
        const length = end - start;
        mappings.push(
            features === Feature.All
                ? [text.length, length, start, length, kind]
                : [text.length, length, start, length, kind, features],
        );
        text += written.slice(start, end);
    };
    const verbatim = (
        start: number,
        end: number,
        features: number = Feature.All,
    ) => {
        let from = start;
        for (let i = start; i < end; i++) {
            if (changed.has(i)) {
                if (i > from) {
                    map(from, i, VERBATIM, features);
                }
                map(i, i + 1, REWRITTEN, features);
                from = i + 1;
            }
        }
        if (end > from) {
            map(from, end, VERBATIM, features);
        }
    };

    const names: Span[] = tracks.map(({ track, labelStart }) => {
        const start = labelStart + track.prefixLength;
        return { end: start + track.name.length, start };
    });
    const groups: Span[] = tracks
        .filter(
            ({ track }) =>
                track.group !== null &&
                tracks.some((other) => other.track.name === track.group),
        )
        .map(({ track, labelStart }) => {
            const start = labelStart + track.groupStart;
            return { end: start + track.group!.length, start };
        });

    // A label is no name of TypeScript's: only its formatting and coloring
    // read it here, and the declarations below answer for its names.
    let at = 0;
    for (const { labelStart, labelEnd } of tracks) {
        verbatim(at, labelStart);
        verbatim(labelStart, labelEnd, LABEL_TEXT);
        at = labelEnd;
    }
    verbatim(at, source.length);

    const tailStart = text.length;
    if (tracks.length > 0) {
        const parameters = tracks
            .map(({ track }) => `${track.name}: TrackTap`)
            .join(', ');
        const values = tracks
            .map(
                ({ track, expression }) =>
                    `${track.name}: (${written.slice(expression.getStart(file), expression.end)})`,
            )
            .join(',\n');
        text += `\n;function ${TRACKS}(${parameters}) { return {\n${values}\n}; }`;
        tracks.forEach(({ track }, i) => {
            text += '\n;var ';
            verbatim(names[i].start, names[i].end, NAME);
            text += ` = ${TRACK_BINDING}(${TRACKS}().${track.name});`;
        });
        for (const group of groups) {
            text += '\n;';
            verbatim(group.start, group.end, NAME);
            text += ';';
        }
        // A track nothing reads is still a track.
        text += `\n;void [${tracks.map(({ track }) => track.name).join(', ')}];`;
        text += '\n;export {};';
    }

    return {
        diagnostics: [
            ...errors.map((error) => ({
                code: 1,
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
        // patch's own copy already reports.
        ...(text.length > tailStart
            ? {
                  diagnosticDirectives: {
                      directives: [[0, 0, tailStart, text.length, IGNORE]],
                      unusedExpectDirectiveDiagnostics: [],
                  },
              }
            : {}),
        extension: '.mts',
        mappings,
        text,
    };
}

/** The inline-binding diagnostic's code; outside TypeScript's own range. */
const INLINE_BINDING_CODE = 90003;

/**
 * The TypeScript `source` reads as, mapped back onto `source`: its inline
 * bindings hoisted (see inlineBindings.ts), then its labels and quotes read.
 */
export function mapPatch(source: string) {
    return mapDesugaredPatch(source, desugarInlineBindings(ts, source));
}

function mapDesugaredPatch(source: string, desugared: Desugared) {
    const mapped = mapDesugared(desugared.text);
    const offsets = new PatchOffsets(desugared.segments);
    return {
        ...mapped,
        diagnostics: [
            ...mapped.diagnostics.flatMap((d) => {
                const span = offsets.spanToPatch(d.start, d.start + d.length);
                return span
                    ? [
                          {
                              ...d,
                              length: span.end - span.start,
                              start: span.start,
                          },
                      ]
                    : [];
            }),
            ...desugared.errors.map((error) => ({
                code: INLINE_BINDING_CODE,
                length: error.end - error.start,
                messageText: error.message,
                start: error.start,
            })),
        ],
        // Text written for the bindings maps to nothing in the patch.
        mappings: mapped.mappings.flatMap(
            ([virtual, length, original, , kind, features]): Mapping[] =>
                offsets
                    .copiedIn(original, original + length)
                    .map(({ start, length: run, source: at }) => {
                        const from = virtual + start - original;
                        return features === undefined
                            ? [from, run, at, run, kind]
                            : [from, run, at, run, kind, features];
                    }),
        ),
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
    const desugared = desugarInlineBindings(ts, source);
    const { mappings, text } = mapDesugaredPatch(source, desugared);
    const ordered = [...mappings].sort((a, b) => a[0] - b[0]);
    return {
        bindings: desugared.bindings,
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
