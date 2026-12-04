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
    trackOfValueName,
    type ShorelineDiagnostic,
    type SourceSpan,
    type TrackKind,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { offsetRangeFromLspRange, rangeFromOffsets } from './lspHelpers';
import {
    SELF_TYPED_CODE,
    TscRewording,
    withoutGeneratedNames,
} from './tscMessages';

/**
 * The errors `noImplicitAny` adds, which a patch shows only for a track whose
 * type depends on itself: a name left untyped is `any`. The option itself is
 * on so that an empty array or `let` takes its type from what is put in it.
 */
const IMPLICIT_ANY_CODES: ReadonlySet<unknown> = new Set([
    7005, 7006, 7008, 7009, 7010, 7011, 7012, 7013, 7014, 7015, 7016, 7017,
    7018, 7019, 7020, 7022, 7023, 7024, 7025, 7026, 7031, 7032, 7033, 7034,
    7051, 7052, 7053, 7055, 7057,
]);

/** That a track's declared name is in its own type, which its value says too. */
const SELF_TYPED_NAME_CODES: ReadonlySet<unknown> = new Set([2502, 2577]);

/** "Cannot find name", also with a suggestion or as a shorthand property. */
const UNKNOWN_NAME_CODES: ReadonlySet<unknown> = new Set([2304, 2552, 18004]);

/** "Cannot assign", to each kind of name that a `:=` can clash with. */
const ASSIGNMENT_CODES: ReadonlySet<unknown> = new Set([
    2539, 2540, 2588, 2628, 2629, 2630, 2631, 2632,
]);

/** The patch's own errors on text that tsc reads as something else. */
const MISREAD_CODES: ReadonlySet<string> = new Set([
    DIAGNOSTIC_CODES.PATCH_SYNTAX,
    DIAGNOSTIC_CODES.WHOLE_BINDING,
]);

/** What an item of tsc's is in the patch. */
interface ReadError {
    item: Diagnostic;
    span: SourceSpan;
    /** The span is around the mistake, which another error may be on. */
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
                        !found.some(
                            (other) =>
                                !other.isVague &&
                                other.item.severity ===
                                    DiagnosticSeverity.Error &&
                                containsSpan(span, other.span),
                        )),
            )
            .map(({ item }) => item);
    }

    private readOne(item: Diagnostic): ReadError[] {
        if (this.isUnsaid(item)) {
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
                isVague,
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

    /**
     * Whether `item` is about a name left untyped, or about the declaration of
     * a track whose own value says the same.
     */
    private isUnsaid(item: Diagnostic): boolean {
        const { lowered, virtualLines } = this.doc;
        const virtual = offsetRangeFromLspRange(virtualLines, item.range);
        if (SELF_TYPED_NAME_CODES.has(item.code)) {
            return lowered.trackDeclarations.some(
                ({ end, start }) =>
                    start <= virtual.start && virtual.start < end,
            );
        }
        const name = lowered.code.slice(virtual.start, virtual.end);
        return (
            IMPLICIT_ANY_CODES.has(item.code) &&
            !(item.code === SELF_TYPED_CODE && trackOfValueName(name) !== null)
        );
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
