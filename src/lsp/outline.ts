import type {
    DocumentSymbol,
    DocumentSymbolParams,
    FoldingRange,
    FoldingRangeParams,
    Position,
    Range,
    SelectionRange,
    SelectionRangeParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import {
    buildPatchDocumentTree,
    type SourceSpan,
    containsSpan,
    trackOfValueName,
} from '@shoreline/lang';
import {
    toPatchRange,
    toVirtualPosition,
    type OpenDocumentState,
} from './documentStore';
import {
    offsetRangeFromLspRange,
    rangeFromOffsets,
    rangeKey,
} from './lspHelpers';
import type { RequestContext } from './serverServices';
import {
    askTsc,
    bindingAt,
    declarationRange,
    openDocument,
    patchSpanIn,
} from './tscQuery';

function comparePositions(a: Position, b: Position): number {
    return a.line - b.line || a.character - b.character;
}

function inOrder(symbols: Iterable<DocumentSymbol>): DocumentSymbol[] {
    return [...symbols].sort((a, b) =>
        comparePositions(a.range.start, b.range.start),
    );
}

export async function handleDocumentSymbol(
    ctx: RequestContext,
    params: DocumentSymbolParams,
): Promise<DocumentSymbol[]> {
    const doc = openDocument(ctx, params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const { docRewriter } = ctx.services;

    /** Where the patch has the name of `symbol`, or null for a generated one. */
    const nameInPatch = ({
        name,
        selectionRange,
    }: DocumentSymbol): Range | null => {
        const range = toPatchRange(
            doc,
            selectionRange,
            SpanMapFeature.DocumentSymbols,
        );
        if (!range || !docRewriter.isInternalName(name)) {
            return range;
        }
        const { end, start } = offsetRangeFromLspRange(doc.lines, range);
        return doc.text.slice(start, end) === name ? range : null;
    };

    /** `symbol` in the patch, or the symbols in it when it is not there. */
    const toPatch = (symbol: DocumentSymbol): DocumentSymbol[] => {
        const children = (symbol.children ?? []).flatMap(toPatch);
        const selectionRange = nameInPatch(symbol);
        if (!selectionRange) {
            return children;
        }
        const range = declarationRange(
            doc,
            symbol.range,
            selectionRange,
            SpanMapFeature.DocumentSymbols,
        );
        return [{ ...symbol, children, range, selectionRange }];
    };

    const found = await askTsc<DocumentSymbol[]>(ctx, doc, 'documentSymbol');
    const symbols = new Map<string, DocumentSymbol>();
    const inTracks = new Map<string, DocumentSymbol[]>();
    for (const symbol of found ?? []) {
        const track =
            doc.validation.validTracks[trackOfValueName(symbol.name) ?? -1];
        if (track && !nameInPatch(symbol)) {
            inTracks.set(track.name.value, toPatch(symbol));
            continue;
        }
        for (const mapped of toPatch(symbol)) {
            symbols.set(rangeKey(mapped.selectionRange), mapped);
        }
    }
    for (const { name } of doc.validation.validTracks) {
        const track = symbols.get(rangeKey(rangeFromOffsets(doc.lines, name)));
        if (track) {
            track.children = inOrder(inTracks.get(name.value) ?? []);
        }
    }
    return inOrder(symbols.values());
}

/** A line that ends a fold with nothing on it but closing brackets. */
const CLOSING_LINE = /^[\s)\]}`]*$/;

/** The lines of `span` that fold, or null when it is on one line. */
function foldOf(
    { lines, text }: OpenDocumentState,
    { end, start }: SourceSpan,
    kind?: FoldingRange['kind'],
): FoldingRange | null {
    const startLine = lines.positionAt(start).line;
    const last = lines.positionAt(end);
    const lastLine = text.slice(end - last.character, end);
    const endLine =
        kind === undefined && CLOSING_LINE.test(lastLine)
            ? last.line - 1
            : last.line;
    return startLine < endLine ? { endLine, kind, startLine } : null;
}

export async function handleFoldingRange(
    ctx: RequestContext,
    params: FoldingRangeParams,
): Promise<FoldingRange[]> {
    const doc = openDocument(ctx, params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const found = await askTsc<FoldingRange[]>(ctx, doc, 'foldingRange');
    const inPatch = (found ?? []).map((fold) => {
        const span = patchSpanIn(
            doc,
            {
                end: { character: fold.endCharacter ?? 0, line: fold.endLine },
                start: {
                    character: fold.startCharacter ?? 0,
                    line: fold.startLine,
                },
            },
            SpanMapFeature.FoldingRanges,
        );
        return span && foldOf(doc, span, fold.kind);
    });
    const slotFolds = buildPatchDocumentTree(doc.parsed, {
        validation: doc.validation,
    }).slots.map((slot) => foldOf(doc, slot.span));
    const folds = new Map<string, FoldingRange>();
    for (const fold of inPatch) {
        if (fold) {
            folds.set(`${fold.startLine}-${fold.endLine}`, fold);
        }
    }
    for (const fold of slotFolds) {
        if (fold) {
            const key = `${fold.startLine}-${fold.endLine}`;
            if (!folds.has(key)) {
                folds.set(key, fold);
            }
        }
    }
    return [...folds.values()].sort(
        (a, b) => a.startLine - b.startLine || b.endLine - a.endLine,
    );
}

/** `spans` around `offset`, each in the one before it, as LSP nests them. */
function nested(
    doc: OpenDocumentState,
    offset: number,
    spans: readonly SourceSpan[],
): SelectionRange {
    const outwards = [...spans].sort(
        (a, b) => a.end - a.start - (b.end - b.start),
    );
    const chain: SourceSpan[] = [];
    let inner: SourceSpan = { end: offset, start: offset };
    for (const span of outwards) {
        const isNew = span.start < inner.start || inner.end < span.end;
        if (isNew && containsSpan(span, inner)) {
            chain.push(span);
            inner = span;
        }
    }
    const ranges = chain.map((span) => rangeFromOffsets(doc.lines, span));
    return (
        ranges.reduceRight<SelectionRange | undefined>(
            (parent, range) => ({ parent, range }),
            undefined,
        ) ?? {
            range: rangeFromOffsets(doc.lines, { end: offset, start: offset }),
        }
    );
}

export async function handleSelectionRange(
    ctx: RequestContext,
    params: SelectionRangeParams,
): Promise<SelectionRange[]> {
    const doc = openDocument(ctx, params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const { bindings, validTracks } = doc.validation;
    const virtual = params.positions.map((position) => {
        const at = doc.lines.offsetAt(position.line, position.character);
        const named = bindingAt(doc, at);
        // tsc has the name somewhere else, and the value in its place.
        return toVirtualPosition(
            doc,
            named ? doc.lines.positionAt(named.node.right.start) : position,
            SpanMapFeature.SelectionRanges,
        );
    });
    const found = await askTsc<SelectionRange[]>(ctx, doc, 'selectionRange', {
        positions: virtual.filter((position) => position !== null),
    });
    const answers = (found ?? []).values();
    const ofPatch: SourceSpan[] = [
        ...bindings.map(({ node }) => node),
        ...bindings.map((b) => ({ end: b.nameEnd, start: b.nameStart })),
        ...validTracks,
        ...validTracks.map(({ label }) => label),
        ...validTracks.map(({ name }) => name),
        { end: doc.text.length, start: 0 },
    ];
    return params.positions.map(({ character, line }, i) => {
        const offset = doc.lines.offsetAt(line, character);
        const spans = [...ofPatch];
        let at = virtual[i] ? answers.next().value : undefined;
        for (; at; at = at.parent) {
            const span = patchSpanIn(
                doc,
                at.range,
                SpanMapFeature.SelectionRanges,
            );
            if (span) {
                spans.push(span);
            }
        }
        return nested(doc, offset, spans);
    });
}
