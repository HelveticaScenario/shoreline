import type {
    DefinitionParams,
    DocumentHighlight,
    DocumentHighlightParams,
    DocumentSymbol,
    DocumentSymbolParams,
    Hover,
    HoverParams,
    Location,
    LocationLink,
    MarkupContent,
    Range,
    ReferenceParams,
    SignatureHelp,
    SignatureHelpParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import type { QuoteStyle } from '@shoreline/prettier-plugin';
import { docsPageUri } from '../shared/dsl/docsIndex';
import type { DocRewriter } from './docRewriter';
import type { DocumentStore } from './documentStore';
import type { TscBridge } from './tscBridge';

export interface NavigationDeps {
    docs: DocumentStore;
    bridge: TscBridge;
    docRewriter: DocRewriter;
    libUri: string;
    getQuoteStyle: () => QuoteStyle;
}

export async function handleHover(
    deps: NavigationDeps,
    params: HoverParams,
    signal: AbortSignal,
): Promise<Hover | null> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return null;
    }
    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.Hover,
        true,
    );
    if (!vPos) {
        return null;
    }

    const hover = await deps.bridge.request<Hover | null>(
        'textDocument/hover',
        { position: vPos, textDocument: { uri: doc.virtualUri } },
        signal,
    );
    if (!hover) {
        return null;
    }

    const quote = deps.getQuoteStyle();
    const rewrite = (content: Hover['contents']): MarkupContent => {
        if (typeof content === 'string') {
            return {
                kind: 'markdown',
                value: deps.docRewriter.rewriteMarkdown(
                    content,
                    deps.libUri,
                    quote,
                ),
            };
        }
        if (Array.isArray(content)) {
            const joined = content
                .map((c) =>
                    typeof c === 'string'
                        ? c
                        : `\`\`\`${c.language}\n${c.value}\n\`\`\``,
                )
                .join('\n\n');
            return {
                kind: 'markdown',
                value: deps.docRewriter.rewriteMarkdown(
                    joined,
                    deps.libUri,
                    quote,
                ),
            };
        }
        const raw =
            'kind' in content
                ? content.value
                : `\`\`\`${content.language}\n${content.value}\n\`\`\``;
        return {
            kind: 'markdown',
            value: deps.docRewriter.rewriteMarkdown(raw, deps.libUri, quote),
        };
    };

    const mappedRange = hover.range
        ? (deps.docs.mapVirtualRangeToOriginal(doc, hover.range) ?? undefined)
        : undefined;

    return {
        contents: rewrite(hover.contents),
        range: mappedRange,
    };
}

export async function handleSignatureHelp(
    deps: NavigationDeps,
    params: SignatureHelpParams,
    signal: AbortSignal,
): Promise<SignatureHelp | null> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return null;
    }
    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.SignatureHelp,
    );
    if (!vPos) {
        return null;
    }

    const help = await deps.bridge.request<SignatureHelp | null>(
        'textDocument/signatureHelp',
        {
            context: params.context,
            position: vPos,
            textDocument: { uri: doc.virtualUri },
        },
        signal,
    );
    if (!help) {
        return null;
    }

    const quote = deps.getQuoteStyle();
    for (const sig of help.signatures) {
        if (sig.documentation) {
            const raw =
                typeof sig.documentation === 'string'
                    ? sig.documentation
                    : sig.documentation.value;
            sig.documentation = {
                kind: 'markdown',
                value: deps.docRewriter.rewriteMarkdown(
                    raw,
                    deps.libUri,
                    quote,
                ),
            };
        }
        for (const p of sig.parameters ?? []) {
            if (p.documentation) {
                const raw =
                    typeof p.documentation === 'string'
                        ? p.documentation
                        : p.documentation.value;
                p.documentation = {
                    kind: 'markdown',
                    value: deps.docRewriter.rewriteMarkdown(
                        raw,
                        deps.libUri,
                        quote,
                    ),
                };
            }
        }
    }

    return help;
}

export async function handleDefinition(
    deps: NavigationDeps,
    params: DefinitionParams,
    signal: AbortSignal,
): Promise<LocationLink[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return [];
    }
    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.Definition,
        true,
    );
    if (!vPos) {
        return [];
    }

    const raw = await deps.bridge.request<
        Location | Location[] | LocationLink[] | null
    >(
        'textDocument/definition',
        { position: vPos, textDocument: { uri: doc.virtualUri } },
        signal,
    );
    if (!raw) {
        return [];
    }

    const list = Array.isArray(raw) ? raw : [raw];
    const links: LocationLink[] = [];
    const libUriLower = deps.libUri.toLowerCase();

    for (const item of list) {
        const targetUri = 'targetUri' in item ? item.targetUri : item.uri;
        const targetRange =
            'targetRange' in item ? item.targetRange : item.range;
        const targetSelRange =
            'targetSelectionRange' in item
                ? item.targetSelectionRange
                : targetRange;
        const originSelectionRange =
            'originSelectionRange' in item && item.originSelectionRange
                ? (deps.docs.mapVirtualRangeToOriginal(
                      doc,
                      item.originSelectionRange,
                  ) ?? undefined)
                : undefined;

        if (
            targetUri.toLowerCase() === libUriLower ||
            targetUri.toLowerCase().endsWith('/shoreline.d.ts')
        ) {
            const docsTarget = deps.docRewriter.lookupDocsAtLibPosition(
                targetSelRange.start.line,
                targetSelRange.start.character,
            );
            if (docsTarget) {
                const zeroRange: Range = {
                    end: { character: 0, line: 0 },
                    start: { character: 0, line: 0 },
                };
                links.push({
                    originSelectionRange,
                    targetRange: zeroRange,
                    targetSelectionRange: zeroRange,
                    targetUri: docsPageUri(docsTarget),
                });
            }
            continue;
        }

        if (targetUri === doc.virtualUri) {
            const mappedRange = deps.docs.mapVirtualRangeToOriginal(
                doc,
                targetRange,
            );
            const mappedSel =
                deps.docs.mapVirtualRangeToOriginal(doc, targetSelRange) ??
                mappedRange;
            if (mappedRange && mappedSel) {
                links.push({
                    originSelectionRange,
                    targetRange: mappedRange,
                    targetSelectionRange: mappedSel,
                    targetUri: doc.uri,
                });
            }
        }
    }

    return links;
}

export async function handleReferences(
    deps: NavigationDeps,
    params: ReferenceParams,
    signal: AbortSignal,
): Promise<Location[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return [];
    }
    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.References,
        true,
    );
    if (!vPos) {
        return [];
    }

    const raw = await deps.bridge.request<Location[] | null>(
        'textDocument/references',
        {
            context: params.context,
            position: vPos,
            textDocument: { uri: doc.virtualUri },
        },
        signal,
    );

    const seen = new Set<string>();
    const out: Location[] = [];
    for (const loc of raw ?? []) {
        if (loc.uri !== doc.virtualUri) {
            continue;
        }
        const range = deps.docs.mapVirtualRangeToOriginal(doc, loc.range);
        if (!range) {
            continue;
        }
        const key = `${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
        if (!seen.has(key)) {
            seen.add(key);
            out.push({ range, uri: doc.uri });
        }
    }
    return out;
}

export async function handleDocumentHighlight(
    deps: NavigationDeps,
    params: DocumentHighlightParams,
    signal: AbortSignal,
): Promise<DocumentHighlight[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return [];
    }
    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.DocumentHighlights,
        true,
    );
    if (!vPos) {
        return [];
    }

    const raw = await deps.bridge.request<DocumentHighlight[] | null>(
        'textDocument/documentHighlight',
        { position: vPos, textDocument: { uri: doc.virtualUri } },
        signal,
    );

    const seen = new Set<string>();
    const out: DocumentHighlight[] = [];
    for (const h of raw ?? []) {
        const range = deps.docs.mapVirtualRangeToOriginal(doc, h.range);
        if (!range) {
            continue;
        }
        const key = `${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
        if (!seen.has(key)) {
            seen.add(key);
            out.push({ kind: h.kind, range });
        }
    }
    return out;
}

export async function handleDocumentSymbol(
    deps: NavigationDeps,
    params: DocumentSymbolParams,
    signal: AbortSignal,
): Promise<DocumentSymbol[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return [];
    }
    await deps.docs.ensureSynced(doc);

    const raw = await deps.bridge.request<DocumentSymbol[] | null>(
        'textDocument/documentSymbol',
        { textDocument: { uri: doc.virtualUri } },
        signal,
    );

    const mapSym = (sym: DocumentSymbol): DocumentSymbol | null => {
        if (deps.docRewriter.isInternalName(sym.name)) {
            return null;
        }
        const selRange = deps.docs.mapVirtualRangeToOriginal(
            doc,
            sym.selectionRange,
        );
        if (!selRange) {
            return null;
        }
        const range =
            deps.docs.mapVirtualRangeToOriginal(doc, sym.range) ?? selRange;
        const children = (sym.children ?? [])
            .map(mapSym)
            .filter((c): c is DocumentSymbol => c !== null);
        return {
            ...sym,
            children: children.length > 0 ? children : undefined,
            range,
            selectionRange: selRange,
        };
    };

    const seen = new Set<string>();
    const out: DocumentSymbol[] = [];
    for (const sym of raw ?? []) {
        const mapped = mapSym(sym);
        if (!mapped) {
            continue;
        }
        const key = `${mapped.name}:${mapped.selectionRange.start.line}:${mapped.selectionRange.start.character}`;
        if (!seen.has(key)) {
            seen.add(key);
            out.push(mapped);
        }
    }
    return out;
}
