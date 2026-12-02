import type {
    CompletionItem,
    CompletionList,
    CompletionParams,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { findInnermostNodeAt, isNode } from '@shoreline/lang';
import type { QuoteStyle } from '@shoreline/prettier-plugin';
import type { DocRewriter } from './docRewriter';
import type { DocumentStore } from './documentStore';
import { rangeFromOffsets, type OpenDocumentState } from './lspHelpers';
import type { WorkspaceAssetEntry } from './protocol';
import type { TscBridge } from './tscBridge';

export interface CompletionContextDeps {
    docs: DocumentStore;
    bridge: TscBridge;
    docRewriter: DocRewriter;
    libUri: string;
    getQuoteStyle: () => QuoteStyle;
    getMidiDevices: () => readonly string[];
    getAssets: () => readonly WorkspaceAssetEntry[];
}

function computeDirectCompletions(
    doc: OpenDocumentState,
    offset: number,
    midiDevices: readonly string[],
    assets: readonly WorkspaceAssetEntry[],
): CompletionItem[] | null {
    const lineStart = doc.text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
    const linePrefix = doc.text.slice(lineStart, offset);

    // 1. Track `$group` suffix completion (`bass$` or `bass$s`)
    const groupMatch =
        /^\s*(?:[sS]__|_[sS]_|[sS]_|_)?[A-Za-z][A-Za-z0-9_]*\$([A-Za-z0-9_]*)$/.exec(
            linePrefix,
        );
    if (groupMatch) {
        const typed = groupMatch[1];
        const replaceRange = rangeFromOffsets(
            doc.lines,
            offset - typed.length,
            offset,
        );
        return doc.lowered.validation.validTracks.map((t) => ({
            detail: 'Track group',
            kind: 6,
            label: t.name.value,
            textEdit: { newText: t.name.value, range: replaceRange },
        }));
    }

    // 2. String literal: MIDI `device:` or workspace asset path
    const hit = findInnermostNodeAt(
        doc.parsed.program,
        Math.max(0, offset - 1),
    );
    if (
        hit &&
        hit.node.type === 'Literal' &&
        typeof hit.node.value === 'string'
    ) {
        const strStart = hit.node.start + 1;
        const strEnd = Math.max(strStart, hit.node.end - 1);
        const propAncestor = hit.ancestors.at(-1);

        if (
            propAncestor?.type === 'Property' &&
            isNode(propAncestor.key) &&
            propAncestor.key.type === 'Identifier' &&
            propAncestor.key.name === 'device'
        ) {
            const replaceRange = rangeFromOffsets(doc.lines, strStart, strEnd);
            return midiDevices.map((dev) => ({
                detail: 'MIDI input device',
                kind: 12,
                label: dev,
                textEdit: { newText: dev, range: replaceRange },
            }));
        }

        const curVal = hit.node.value;
        if (
            assets.length > 0 &&
            (curVal.startsWith('/') ||
                curVal.startsWith('builtin/') ||
                curVal.startsWith('./'))
        ) {
            const replaceRange = rangeFromOffsets(doc.lines, strStart, strEnd);
            return assets.map((asset) => ({
                detail: `Workspace ${asset.kind} asset`,
                kind: 17,
                label: asset.path,
                textEdit: { newText: asset.path, range: replaceRange },
            }));
        }
    }

    return null;
}

export async function handleCompletion(
    deps: CompletionContextDeps,
    params: CompletionParams,
    signal: AbortSignal,
): Promise<CompletionList> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return { isIncomplete: false, items: [] };
    }
    const offset = doc.lines.offsetAt(
        params.position.line,
        params.position.character,
    );

    const direct = computeDirectCompletions(
        doc,
        offset,
        deps.getMidiDevices(),
        deps.getAssets(),
    );
    if (direct) {
        return { isIncomplete: false, items: direct };
    }

    await deps.docs.ensureSynced(doc);
    const vPos = deps.docs.projectToVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.Completion,
    );
    if (!vPos) {
        return { isIncomplete: false, items: [] };
    }

    const raw = await deps.bridge.request<
        CompletionList | CompletionItem[] | null
    >(
        'textDocument/completion',
        {
            context: params.context,
            position: vPos,
            textDocument: { uri: doc.virtualUri },
        },
        signal,
    );

    const rawItems = Array.isArray(raw) ? raw : (raw?.items ?? []);
    const items: CompletionItem[] = [];
    for (const item of rawItems) {
        if (deps.docRewriter.isInternalName(item.label)) {
            continue;
        }
        const next: CompletionItem = { ...item };
        if (
            deps.docRewriter.isExperimentalLabel(item.label) &&
            (item.kind === 3 || item.kind === 2)
        ) {
            next.labelDetails = {
                ...next.labelDetails,
                description: 'experimental',
            };
        }
        if (next.textEdit && 'range' in next.textEdit) {
            const mappedRange = deps.docs.mapVirtualRangeToOriginal(
                doc,
                next.textEdit.range,
            );
            if (mappedRange) {
                next.textEdit = { ...next.textEdit, range: mappedRange };
            } else {
                delete next.textEdit;
            }
        }
        items.push(next);
    }

    return {
        isIncomplete: !Array.isArray(raw) && Boolean(raw?.isIncomplete),
        items,
    };
}

export async function handleCompletionResolve(
    deps: CompletionContextDeps,
    item: CompletionItem,
    signal: AbortSignal,
): Promise<CompletionItem> {
    const resolved = (await deps.bridge
        .request('completionItem/resolve', item, signal)
        .catch(() => item)) as CompletionItem;
    if (resolved?.documentation) {
        const rawDoc =
            typeof resolved.documentation === 'string'
                ? resolved.documentation
                : resolved.documentation.value;
        resolved.documentation = {
            kind: 'markdown',
            value: deps.docRewriter.rewriteMarkdown(
                rawDoc,
                deps.libUri,
                deps.getQuoteStyle(),
            ),
        };
    }
    return resolved ?? item;
}
