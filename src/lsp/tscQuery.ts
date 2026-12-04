import type {
    Position,
    Range,
    TextDocumentPositionParams,
} from 'vscode-languageserver-protocol';
import {
    getTouchingToken,
    SpanMapFeature,
    SpanMapKind,
    type Node as RemoteNode,
} from 'typescript-7/ast';
import { isBinaryExpression } from 'typescript-7/ast/is';
import { SymbolFlags } from 'typescript-7/async';
import {
    containsSpan,
    isSameSpan,
    spanOf,
    type AnalyzedBinding,
    type SourceSpan,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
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

/** The open document `uri`, which the type checker has open too. */
export function openDocument(
    { services }: RequestContext,
    uri: string,
): OpenDocumentState | null {
    const doc = services.docs.get(uri);
    if (!doc) {
        return null;
    }
    services.docs.ensureSynced(doc);
    return doc;
}

/** The open document that `params` are about, and the place in it. */
export function openDocumentAt(
    ctx: RequestContext,
    { position, textDocument }: TextDocumentPositionParams,
): { doc: OpenDocumentState; offset: number } | null {
    const doc = openDocument(ctx, textDocument.uri);
    return (
        doc && {
            doc,
            offset: doc.lines.offsetAt(position.line, position.character),
        }
    );
}

/** tsc's answer to `textDocument/<method>` about all of `doc`. */
export function askTsc<T>(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    method: string,
    params: object = {},
): Promise<T | null> {
    return services.bridge.request<T | null>(
        `textDocument/${method}`,
        { ...params, textDocument: { uri: doc.virtualUri } },
        signal,
    );
}

/**
 * tsc's answer at `position` of `doc`, or null where `feature` reads nothing.
 * A track's mute or solo prefix stands for its name.
 */
export async function askTscAt<T>(
    ctx: RequestContext,
    doc: OpenDocumentState,
    method: string,
    position: Position,
    feature: SpanMapFeature,
    params: object = {},
): Promise<T | null> {
    const virtual = toVirtualPosition(doc, position, feature, true);
    return virtual
        ? askTsc<T>(ctx, doc, method, { ...params, position: virtual })
        : null;
}

/**
 * The patch text that a virtual range has in it, from the first of it to the
 * last, or null when the range is only generated code.
 */
export function patchSpanIn(
    { lowered, text, virtualLines }: OpenDocumentState,
    range: Range,
    feature: SpanMapFeature,
): SourceSpan | null {
    const virtual = offsetRangeFromLspRange(virtualLines, range);
    let start = text.length;
    let end = 0;
    for (const segment of lowered.segments) {
        const { features, kind, originalEnd, originalStart, virtualStart } =
            segment;
        const from = Math.max(virtual.start, virtualStart);
        const to = Math.min(virtual.end, segment.virtualEnd);
        if (!features || (features & feature) === 0 || to <= from) {
            continue;
        }
        const copied = kind === SpanMapKind.Verbatim;
        const first = copied
            ? originalStart + (from - virtualStart)
            : originalStart;
        const last = copied ? originalStart + (to - virtualStart) : originalEnd;
        start = Math.min(start, first);
        end = Math.max(end, last);
    }
    if (end <= start) {
        return null;
    }
    const covered = text.slice(start, end);
    return {
        end: start + covered.trimEnd().length,
        start: end - covered.trimStart().length,
    };
}

/**
 * The text that declares the track or `:=` name whose name is `name`: a track's
 * whole statement, or a name through its value.
 */
export function declarationSpan(
    { validation }: OpenDocumentState,
    name: SourceSpan,
): SourceSpan | null {
    const track = validation.validTracks.find((t) => isSameSpan(t.name, name));
    const binding = validation.bindings.find(
        (b) => b.nameStart === name.start && b.nameEnd === name.end,
    );
    const node = track ?? binding?.node;
    return node ? spanOf(node) : null;
}

/**
 * The range of the whole declaration at `target` of the lowered code, whose
 * name is at `selection` of the patch.
 */
export function declarationRange(
    doc: OpenDocumentState,
    target: Range,
    selection: Range,
    feature: SpanMapFeature,
): Range {
    const name = offsetRangeFromLspRange(doc.lines, selection);
    const span =
        declarationSpan(doc, name) ?? patchSpanIn(doc, target, feature);
    return span && containsSpan(span, name)
        ? rangeFromOffsets(doc.lines, span)
        : selection;
}

/** The `:=` name at `offset`. */
export function bindingAt(
    { validation }: OpenDocumentState,
    offset: number,
): AnalyzedBinding | undefined {
    return validation.bindings.find(
        (b) => b.nameStart <= offset && offset <= b.nameEnd,
    );
}

/** The `found` places that are in the patch, once each, and where. */
export function inPatch<T extends { range: Range }>(
    doc: OpenDocumentState,
    found: readonly T[],
    feature: SpanMapFeature,
): T[] {
    const places = new Map<string, T>();
    for (const place of found) {
        const range = toPatchRange(doc, place.range, feature);
        if (range) {
            places.set(rangeKey(range), { ...place, range });
        }
    }
    return [...places.values()];
}

/** Whether the library declares a value `name` for every patch. */
export async function isLibraryName(
    { checker }: CheckerContext,
    name: string,
    libPath: string,
): Promise<boolean> {
    const symbol = await checker.resolveName(name, SymbolFlags.Value, {
        document: libPath,
        position: 0,
    });
    return symbol !== undefined;
}

/**
 * The assignment that the `:=` name ending at `nameEnd` of the patch is in the
 * lowered code. Its type is the value's.
 */
export function bindingAssignment(
    context: CheckerContext,
    nameEnd: number,
): RemoteNode | null {
    const end = context.toVirtual(nameEnd, SpanMapFeature.Hover);
    if (end === null) {
        return null;
    }
    const { parent } = getTouchingToken(context.sourceFile, end - 1);
    return isBinaryExpression(parent) ? parent : null;
}
