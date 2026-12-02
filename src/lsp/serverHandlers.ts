import type { ModuleSchema } from '@modular/core';
import type {
    CodeAction,
    CodeActionParams,
    Diagnostic,
    DocumentFormattingParams,
    InlayHint,
    InlayHintParams,
    TextEdit,
} from 'vscode-languageserver-protocol';
import type { DocumentStore } from './documentStore';
import { computeInlayHints } from './inlayHints';
import {
    formatShorelineText,
    minimalTextEdits,
    offsetRangeFromLspRange,
    rangeFromOffsets,
} from './lspHelpers';
import type { RunOutputHintRecord, ShorelineLspSettings } from './protocol';
import { computeQuickFixes } from './quickFixes';
import { computeRefactors } from './refactors';
import {
    computeShorelineSemanticDiagnostics,
    mapAndRewriteTsDiagnostic,
} from './trackSemantics';
import type { TscBridge } from './tscBridge';

export interface ServerHandlerDeps {
    bridge: TscBridge;
    docs: DocumentStore;
    libPath: string;
    getSchemas: () => readonly ModuleSchema[];
    getSettings: () => ShorelineLspSettings;
    getRunResults: (uri: string) => readonly RunOutputHintRecord[];
}

export async function handleDiagnostic(
    deps: ServerHandlerDeps,
    params: { textDocument: { uri: string } },
    signal: AbortSignal,
): Promise<{ kind: 'full'; items: Diagnostic[] }> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc || doc.isDocsExample) {
        return { items: [], kind: 'full' };
    }
    const expectedVersion = doc.version;
    await deps.docs.ensureSynced(doc);

    const stage1: Diagnostic[] = doc.lowered.diagnostics.map((d) => ({
        code: d.code,
        message: d.message,
        range: rangeFromOffsets(doc.lines, d.start, d.end),
        severity: d.severity === 'warning' ? 2 : 1,
        source: 'shoreline',
    }));

    const [tsReport, semanticDiags] = await Promise.all([
        deps.bridge
            .request<{ items?: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri: doc.virtualUri } },
                signal,
            )
            .catch(() => ({ items: [] as Diagnostic[] })),
        computeShorelineSemanticDiagnostics(doc, deps.bridge, deps.libPath),
    ]);

    const latest = deps.docs.get(doc.uri);
    if (!latest || latest.version !== expectedVersion) {
        const err = new Error('Document modified') as Error & { code?: number };
        err.code = -32801;
        throw err;
    }

    const mappedTs: Diagnostic[] = [];
    for (const d of tsReport?.items ?? []) {
        const rewritten = mapAndRewriteTsDiagnostic(d, doc);
        if (rewritten) {
            mappedTs.push(rewritten);
        }
    }

    const seen = new Set<string>();
    const merged: Diagnostic[] = [];
    for (const diag of [...stage1, ...semanticDiags, ...mappedTs]) {
        const msgText =
            typeof diag.message === 'string'
                ? diag.message
                : diag.message.value;
        const key = `${diag.range.start.line}:${diag.range.start.character}:${diag.range.end.line}:${diag.range.end.character}:${msgText}`;
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(diag);
        }
    }
    return { items: merged, kind: 'full' };
}

export async function handleCodeAction(
    deps: ServerHandlerDeps,
    params: CodeActionParams,
): Promise<CodeAction[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc || doc.isDocsExample) {
        return [];
    }
    await deps.docs.ensureSynced(doc);
    const only = params.context.only;
    const wantsQuickFix =
        !only ||
        only.some((k) => k === 'quickfix' || k.startsWith('quickfix.'));
    const wantsRefactor =
        !only ||
        only.some((k) => k === 'refactor' || k.startsWith('refactor.'));

    const sel = offsetRangeFromLspRange(doc.lines, params.range);
    const actions: CodeAction[] = [];
    const settings = deps.getSettings();
    if (wantsQuickFix) {
        actions.push(
            ...(await computeQuickFixes(
                doc,
                sel.start,
                params.context,
                deps.bridge,
                deps.getSchemas(),
                settings,
            )),
        );
    }
    if (wantsRefactor && !doc.parsed.recovered) {
        actions.push(
            ...(await computeRefactors(doc, sel, deps.bridge, settings)),
        );
    }
    return actions;
}

export async function handleInlayHint(
    deps: ServerHandlerDeps,
    params: InlayHintParams,
): Promise<InlayHint[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc || doc.isDocsExample) {
        return [];
    }
    await deps.docs.ensureSynced(doc);
    return computeInlayHints(
        doc,
        params.range,
        deps.bridge,
        deps.getSchemas(),
        deps.getRunResults(doc.uri),
    );
}

export async function handleFormatting(
    deps: ServerHandlerDeps,
    params: DocumentFormattingParams,
): Promise<TextEdit[]> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc || doc.parsed.recovered) {
        return [];
    }
    const settings = deps.getSettings();
    const formatted = await formatShorelineText(doc.text, {
        ...settings,
        tabWidth: params.options?.tabSize ?? settings.tabWidth,
    });
    return minimalTextEdits(doc.lines, doc.text, formatted);
}
