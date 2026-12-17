import {
    DocumentHighlightKind,
    type DefinitionParams,
    type DocumentHighlight,
    type DocumentHighlightParams,
    type ImplementationParams,
    type Location,
    type LocationLink,
    type ReferenceParams,
    type ServerCapabilities,
    type TypeDefinitionParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { getNameOfDeclaration } from 'typescript-7/ast/utils';
import { fileNameToDocumentURI } from 'typescript-7/async';
import {
    LineIndex,
    type AnalyzedBinding,
    type Identifier,
} from '@shoreline/lang';
import { docsPageUri } from '../shared/dsl/docsIndex';
import { toPatchRange, type OpenDocumentState } from './documentStore';
import {
    FILE_START,
    offsetRangeFromLspRange,
    rangeFromOffsets,
    rangeKey,
} from './lspHelpers';
import { HINT_TIMEOUT_MS } from './checker';
import type { RequestContext } from './serverServices';
import {
    askTscAt,
    bindingAssignment,
    bindingAt,
    declarationRange,
    declarationSpan,
    inPatch,
    openDocument,
    openDocumentAt,
} from './tscQuery';

export const NAVIGATION_CAPABILITIES: ServerCapabilities = {
    definitionProvider: true,
    documentHighlightProvider: true,
    documentSymbolProvider: true,
    foldingRangeProvider: true,
    hoverProvider: true,
    implementationProvider: true,
    referencesProvider: true,
    selectionRangeProvider: true,
    signatureHelpProvider: {
        retriggerCharacters: [')'],
        triggerCharacters: ['(', ',', '<'],
    },
    typeDefinitionProvider: true,
};

/**
 * Where tsc's `targets` are: in the patch, or on the Docs page of a name the
 * DSL declares. A target anywhere else has nowhere to show.
 */
function toLinks(
    { services }: RequestContext,
    doc: OpenDocumentState,
    targets: readonly (Location | LocationLink)[],
    feature: SpanMapFeature,
): LocationLink[] {
    const { docRewriter, paths } = services;
    const links = new Map<string, LocationLink>();
    for (const item of targets) {
        const link: LocationLink =
            'targetUri' in item
                ? item
                : {
                      targetRange: item.range,
                      targetSelectionRange: item.range,
                      targetUri: item.uri,
                  };
        const origin = link.originSelectionRange
            ? (toPatchRange(doc, link.originSelectionRange, feature) ??
              undefined)
            : undefined;
        if (
            link.targetUri === paths.libUri ||
            link.targetUri === paths.libUriV2
        ) {
            const { character, line } = link.targetSelectionRange.start;
            const page =
                link.targetUri === paths.libUriV2
                    ? docRewriter.lookupDocsAtLibV2Position(line, character)
                    : docRewriter.lookupDocsAtLibPosition(line, character);
            if (page) {
                const targetUri = docsPageUri(page);
                links.set(targetUri, {
                    originSelectionRange: origin,
                    targetRange: FILE_START,
                    targetSelectionRange: FILE_START,
                    targetUri,
                });
            }
        } else if (link.targetUri === doc.virtualUri) {
            const selection = toPatchRange(
                doc,
                link.targetSelectionRange,
                feature,
            );
            if (selection) {
                links.set(rangeKey(selection), {
                    originSelectionRange: origin,
                    targetRange: declarationRange(
                        doc,
                        link.targetRange,
                        selection,
                        feature,
                    ),
                    targetSelectionRange: selection,
                    targetUri: doc.uri,
                });
            }
        }
    }
    return [...links.values()];
}

type Targets = Location | (Location | LocationLink)[] | null;

function listOf(targets: Targets): (Location | LocationLink)[] {
    return Array.isArray(targets) ? targets : targets ? [targets] : [];
}

async function linksFor(
    ctx: RequestContext,
    method: string,
    { position, textDocument }: DefinitionParams | ImplementationParams,
    feature: SpanMapFeature,
): Promise<LocationLink[]> {
    const doc = openDocument(ctx, textDocument.uri);
    if (!doc) {
        return [];
    }
    const found = await askTscAt<Targets>(ctx, doc, method, position, feature);
    return toLinks(ctx, doc, listOf(found), feature);
}

export function handleDefinition(
    ctx: RequestContext,
    params: DefinitionParams,
): Promise<LocationLink[]> {
    return linksFor(ctx, 'definition', params, SpanMapFeature.Definition);
}

export function handleImplementation(
    ctx: RequestContext,
    params: ImplementationParams,
): Promise<LocationLink[]> {
    return linksFor(
        ctx,
        'implementation',
        params,
        SpanMapFeature.Implementation,
    );
}

/** Where the types of a `:=` name's value are declared. */
async function valueTypeDeclarations(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    { nameEnd }: AnalyzedBinding,
): Promise<Location[]> {
    return services.checker.withChecker(
        doc,
        { signal, timeoutMs: HINT_TIMEOUT_MS },
        async (context) => {
            const node = bindingAssignment(context, nameEnd);
            if (!node) {
                return [];
            }
            const type = await context.checker.getTypeAtLocation(node);
            const symbols = await Promise.all(
                (type.isUnionType() ? await type.getTypes() : [type]).map(
                    (part) => part.getSymbol(),
                ),
            );
            const handles = symbols.flatMap((s) => s?.declarations ?? []);
            const found = await Promise.all(handles.map((h) => h.resolve()));
            return found
                .filter((d) => d !== undefined)
                .map((declaration) => {
                    const file = declaration.getSourceFile();
                    const name =
                        getNameOfDeclaration(declaration) ?? declaration;
                    return {
                        range: rangeFromOffsets(new LineIndex(file.text), {
                            end: name.end,
                            start: name.getStart(file),
                        }),
                        uri: fileNameToDocumentURI(file.fileName),
                    };
                });
        },
    );
}

export async function handleTypeDefinition(
    ctx: RequestContext,
    params: TypeDefinitionParams,
): Promise<LocationLink[]> {
    const at = openDocumentAt(ctx, params);
    if (!at) {
        return [];
    }
    const { doc, offset } = at;
    const binding = bindingAt(doc, offset);
    const named = binding
        ? doc.scopes.resolve(binding.node.id as Identifier)
        : null;
    // tsc tells the type of a `:=` name only where the name is read.
    const use = named ? doc.scopes.references(named)[0] : undefined;
    const feature = SpanMapFeature.TypeDefinition;
    const found =
        binding && !use
            ? await valueTypeDeclarations(ctx, doc, binding)
            : await askTscAt<Targets>(
                  ctx,
                  doc,
                  'typeDefinition',
                  use ? doc.lines.positionAt(use.start) : params.position,
                  feature,
              );
    return toLinks(ctx, doc, listOf(found), feature);
}

export async function handleReferences(
    ctx: RequestContext,
    params: ReferenceParams,
): Promise<Location[]> {
    const doc = openDocument(ctx, params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const feature = SpanMapFeature.References;
    const found = await askTscAt<Location[]>(
        ctx,
        doc,
        'references',
        params.position,
        feature,
        { context: params.context },
    );
    const own = (found ?? []).filter(({ uri }) => uri === doc.virtualUri);
    // tsc reads the declaration it has for a `:=` name as a use.
    const isDeclaration = ({ range }: Location) =>
        !params.context.includeDeclaration &&
        declarationSpan(doc, offsetRangeFromLspRange(doc.lines, range)) !==
            null;
    return inPatch(doc, own, feature)
        .filter((place) => !isDeclaration(place))
        .map(({ range }) => ({ range, uri: doc.uri }));
}

export async function handleDocumentHighlight(
    ctx: RequestContext,
    params: DocumentHighlightParams,
): Promise<DocumentHighlight[]> {
    const doc = openDocument(ctx, params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const feature = SpanMapFeature.DocumentHighlights;
    const found = await askTscAt<DocumentHighlight[]>(
        ctx,
        doc,
        'documentHighlight',
        params.position,
        feature,
    );
    return inPatch(doc, found ?? [], feature).map(({ kind, range }) => ({
        // tsc reads the declaration it has for a `:=` name as no write.
        kind: declarationSpan(doc, offsetRangeFromLspRange(doc.lines, range))
            ? DocumentHighlightKind.Write
            : kind,
        range,
    }));
}
