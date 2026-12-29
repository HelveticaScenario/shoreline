import {
    DiagnosticSeverity,
    type Diagnostic,
    type DiagnosticRelatedInformation,
    type Range,
} from 'vscode-languageserver-protocol';
import {
    containsSpan,
    DIAGNOSTIC_CODES,
    isSameSpan,
    refusedNames,
    TakenNames,
    toPatchSpan,
    trackCallAt,
    type ShorelineDiagnostic,
    type SourceSpan,
    type TrackKind,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { expectedTypesOf } from './expectedTypes';
import { offsetRangeFromLspRange, rangeFromOffsets } from './lspHelpers';
import { TscRewording, withoutGeneratedNames } from './tscMessages';

/**
 * The errors `noImplicitAny` adds, which a patch never shows: a name left
 * untyped is `any`. The option itself is on so that an empty array or `let`
 * takes its type from what is put in it.
 */
const IMPLICIT_ANY_CODES: ReadonlySet<unknown> = new Set([
    7005, 7006, 7008, 7009, 7010, 7011, 7012, 7013, 7014, 7015, 7016, 7017,
    7018, 7019, 7020, 7022, 7023, 7024, 7025, 7026, 7031, 7032, 7033, 7034,
    7051, 7052, 7053, 7055, 7057,
]);

/** "Cannot find name", also with a suggestion or as a shorthand property. */
const UNKNOWN_NAME_CODES: ReadonlySet<unknown> = new Set([2304, 2552, 18004]);

/** "Cannot assign", to each kind of name that a `:=` can clash with. */
const ASSIGNMENT_CODES: ReadonlySet<unknown> = new Set([
    2539, 2540, 2588, 2628, 2629, 2630, 2631, 2632,
]);

/** "Does not satisfy", which lowered code checks each expected type with. */
const SATISFIES_CODE = 1360;

/** The patch's own errors on text that tsc reads as something else. */
const MISREAD_CODES: ReadonlySet<string> = new Set([
    DIAGNOSTIC_CODES.PATCH_SYNTAX,
    DIAGNOSTIC_CODES.WHOLE_BINDING,
]);

/** What an item of tsc's is in the patch. */
interface ReadError {
    item: Diagnostic;
    span: SourceSpan;
    /** The span is around the mistake, which an error inside it may say. */
    isVague: boolean;
}

function overlaps(a: SourceSpan, b: SourceSpan): boolean {
    return (
        a.start < Math.max(b.end, b.start + 1) &&
        b.start < Math.max(a.end, a.start + 1)
    );
}

/**
 * Reads what tsc reports on the lowered code of `doc` as errors in the patch.
 * Each mistake has one message, so it leaves out what one of the patch's own
 * errors covers, and nothing it says is about generated code.
 */
export class TscDiagnosticReader {
    private readonly refusedNames: ReadonlySet<string>;
    private readonly boundNames: ReadonlySet<number>;
    private readonly rewording: TscRewording;
    private readonly takenNames: TakenNames;
    /** Where each `:=` whose value is checked against an expected type is. */
    private readonly expectedBindings: readonly SourceSpan[];

    constructor(
        private readonly doc: OpenDocumentState,
        private readonly ownErrors: readonly ShorelineDiagnostic[],
        kinds: ReadonlyMap<string, TrackKind>,
    ) {
        this.rewording = new TscRewording(doc, kinds);
        this.refusedNames = refusedNames(
            doc.parsed.program,
            doc.validation,
            ownErrors,
        );
        this.takenNames = new TakenNames(
            this.ownErrors
                .filter(({ code }) => code === DIAGNOSTIC_CODES.TAKEN_NAME)
                .map(({ end, start }) => doc.text.slice(start, end)),
            doc.parsed.program,
        );
        this.boundNames = new Set(
            doc.validation.bindings.map(({ nameStart }) => nameStart),
        );
        this.expectedBindings = [
            ...expectedTypesOf(doc.validation, doc.expected).keys(),
        ];
    }

    read(items: readonly Diagnostic[]): Diagnostic[] {
        // Such a name can stand in for one that lowered code is written with.
        if (
            this.ownErrors.some(
                ({ code }) => code === DIAGNOSTIC_CODES.GENERATED_NAME,
            )
        ) {
            return [];
        }
        const found = items.flatMap((item) => this.readOne(item));
        return found
            .filter(
                ({ isVague, item, span }, i) =>
                    // Two items of tsc's can stand for one mistake.
                    !found
                        .slice(0, i)
                        .some(
                            (earlier) =>
                                isSameSpan(earlier.span, span) &&
                                earlier.item.message === item.message,
                        ) &&
                    (!isVague ||
                        (!this.hasOwnErrorIn(span) &&
                            !found.some(
                                (other) =>
                                    (!other.isVague ||
                                        !isSameSpan(span, other.span)) &&
                                    other.item.severity ===
                                        DiagnosticSeverity.Error &&
                                    containsSpan(span, other.span),
                            ))),
            )
            .map(({ item }) => item);
    }

    /** Whether one of the patch's own errors is in `span`. */
    private hasOwnErrorIn(span: SourceSpan): boolean {
        return this.ownErrors.some((own) => containsSpan(span, own));
    }

    private readOne(item: Diagnostic): ReadError[] {
        if (IMPLICIT_ANY_CODES.has(item.code)) {
            return [];
        }
        // The place a `:=` is in reports a value that does not fit it.
        if (item.code === SATISFIES_CODE && !this.toPatch(item.range)) {
            return [];
        }
        const span = this.locate(item);
        if (
            !span ||
            this.doc.parsed.broken.some((broken) => overlaps(broken, span)) ||
            this.isRepeated(item, span) ||
            this.takenNames.isUsedAt(span)
        ) {
            return [];
        }
        const { doc } = this;
        const { relatedInformation, ...rest } = item;
        const related = this.readRelated(relatedInformation ?? []);
        return this.rewording
            .reword(item, span)
            .map(({ isVague = false, message, span: at }) => ({
                // A mistake in a `:=` value is also reported where it is.
                isVague:
                    isVague ||
                    this.expectedBindings.some((bound) =>
                        isSameSpan(bound, at),
                    ),
                item: {
                    ...rest,
                    message,
                    range: rangeFromOffsets(doc.lines, at),
                    ...(related.length > 0
                        ? { relatedInformation: related }
                        : {}),
                },
                span: at,
            }));
    }

    /** Where `range` of the lowered code is in the patch, if it is. */
    private toPatch(range: Range): SourceSpan | null {
        const { lowered, virtualLines } = this.doc;
        const virtual = offsetRangeFromLspRange(virtualLines, range);
        const mapped = toPatchSpan(lowered.spanMap, virtual)?.span;
        const isLost = mapped && mapped.start >= mapped.end;
        return !mapped || (isLost && virtual.start < virtual.end)
            ? null
            : mapped;
    }

    /** Where `item` is in the patch: on the label if in a track's own code. */
    private locate(item: Diagnostic): SourceSpan | null {
        const span = this.toPatch(item.range);
        if (span || item.severity !== DiagnosticSeverity.Error) {
            return span;
        }
        const { lowered, validation, virtualLines } = this.doc;
        const { character, line } = item.range.start;
        const start = virtualLines.offsetAt(line, character);
        const call = trackCallAt(lowered.trackCallSpans, start);
        const declared = lowered.trackDeclarations.findIndex(
            (text) => text.start <= start && start < text.end,
        );
        return call
            ? { end: call.labelEnd, start: call.labelStart }
            : (validation.validTracks[declared]?.label ?? null);
    }

    /** Whether one of the patch's own errors already says what `item` does. */
    private isRepeated(item: Diagnostic, span: SourceSpan): boolean {
        const code = Number(item.code);
        const isSyntaxError = code >= 1000 && code < 2000;
        const covered = this.ownErrors.some((own) =>
            isSyntaxError || MISREAD_CODES.has(own.code)
                ? overlaps(own, span)
                : item.severity === DiagnosticSeverity.Error &&
                  isSameSpan(own, span),
        );
        const name = this.doc.text.slice(span.start, span.end);
        return (
            covered ||
            (UNKNOWN_NAME_CODES.has(code) && this.refusedNames.has(name)) ||
            (ASSIGNMENT_CODES.has(code) && this.boundNames.has(span.start))
        );
    }

    /** The links into the patch itself. */
    private readRelated(
        related: readonly DiagnosticRelatedInformation[],
    ): DiagnosticRelatedInformation[] {
        const { doc } = this;
        return related.flatMap(({ location, message }) => {
            const span =
                location.uri === doc.virtualUri
                    ? this.toPatch(location.range)
                    : null;
            return span
                ? [
                      {
                          location: {
                              range: rangeFromOffsets(doc.lines, span),
                              uri: doc.uri,
                          },
                          message: withoutGeneratedNames(message, doc),
                      },
                  ]
                : [];
        });
    }
}
