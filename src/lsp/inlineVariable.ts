import { fileURLToPath } from 'node:url';
import type { CodeAction } from 'vscode-languageserver-protocol';
import { SpanMap, SpanMapFeature } from 'typescript-7/ast';
import {
    isIdentifier,
    isNode,
    projectOriginalPosition,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import {
    BATCH_TIMEOUT_MS,
    findRemoteNodeBySpan,
    formatShorelineText,
    isValidShoreline,
    minimalTextEdits,
    versionedWorkspaceEdit,
    withTimeout,
    type OpenDocumentState,
} from './lspHelpers';
import type { ShorelineLspSettings } from './protocol';
import type { TscBridge } from './tscBridge';

export async function computeInlineVariableRefactor(
    doc: OpenDocumentState,
    ident: ShorelineNode & { name: string },
    bridge: TscBridge,
    settings: ShorelineLspSettings,
): Promise<CodeAction | null> {
    let declStmt: ShorelineNode | null = null;
    let declInit: ShorelineNode | null = null;
    let declIdStart = -1;
    let declIdEnd = -1;

    walkAst(doc.parsed.program, (node) => {
        if (
            node.type === 'VariableDeclaration' &&
            node.kind === 'const' &&
            Array.isArray(node.declarations) &&
            node.declarations.length === 1
        ) {
            const d = node.declarations[0];
            if (
                isNode(d) &&
                isIdentifier(d.id) &&
                d.id.name === ident.name &&
                isNode(d.init)
            ) {
                declStmt = node;
                declInit = d.init;
                declIdStart = d.id.start;
                declIdEnd = d.id.end;
            }
        }
    });

    if (!declStmt || !declInit) {
        return null;
    }
    const api = await bridge.getApi();
    if (!api) {
        return null;
    }

    const refSpans = await withTimeout(
        (async () => {
            const file = fileURLToPath(doc.virtualUri);
            const snapshot = await api.getCurrentLanguageServerSnapshot();
            try {
                const project = await snapshot.getDefaultProjectForFile(file);
                const sourceFile = await project?.program.getSourceFile(file);
                if (
                    !project ||
                    !sourceFile ||
                    sourceFile.text !== doc.lowered.code
                ) {
                    return null;
                }
                const vStart = projectOriginalPosition(
                    doc.lowered.spanMap,
                    declIdStart,
                    SpanMapFeature.References,
                );
                const vEnd = projectOriginalPosition(
                    doc.lowered.spanMap,
                    declIdEnd - 1,
                    SpanMapFeature.References,
                );
                if (vStart === null || vEnd === null) {
                    return null;
                }
                const rNode = findRemoteNodeBySpan(
                    sourceFile,
                    vStart,
                    vEnd + 1,
                );
                if (!rNode) {
                    return null;
                }
                const sym = await project.checker.getSymbolAtLocation(rNode);
                if (!sym) {
                    return null;
                }
                const handles =
                    await project.checker.getReferencesToSymbolInFile(
                        file,
                        sym,
                    );
                const spans: { start: number; end: number }[] = [];
                const seen = new Set<string>();
                for (const h of handles) {
                    const resolved = await h.resolve(project);
                    if (!resolved) {
                        continue;
                    }
                    const slice = sourceFile.text.slice(
                        resolved.pos,
                        resolved.end,
                    );
                    const trimStart =
                        resolved.pos +
                        (slice.length - slice.trimStart().length);
                    const mapped = doc.lowered.spanMap.virtualToOriginalSpan({
                        end: resolved.end,
                        pos: trimStart,
                    });
                    if (!SpanMap.isExact(mapped.fidelity)) {
                        continue;
                    }
                    const s = mapped.range.pos;
                    const e = mapped.range.end;
                    if (s === declIdStart && e === declIdEnd) {
                        continue;
                    }
                    const key = `${s}:${e}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        spans.push({ end: e, start: s });
                    }
                }
                return spans;
            } finally {
                await snapshot.dispose();
            }
        })(),
        BATCH_TIMEOUT_MS,
        null,
    );

    if (!refSpans || refSpans.length === 0) {
        return null;
    }

    const initNode = declInit as ShorelineNode;
    const stmtNode = declStmt as ShorelineNode;
    const initRaw = doc.text.slice(initNode.start, initNode.end);
    const needsParens =
        initNode.type === 'BinaryExpression' ||
        initNode.type === 'LogicalExpression' ||
        initNode.type === 'ConditionalExpression' ||
        initNode.type === 'ArrowFunctionExpression' ||
        initNode.type === 'ObjectExpression';
    const replacement = needsParens ? `(${initRaw})` : initRaw;

    let stmtDeleteEnd = stmtNode.end;
    if (doc.text[stmtDeleteEnd] === '\n') {
        stmtDeleteEnd++;
    } else if (
        doc.text[stmtDeleteEnd] === '\r' &&
        doc.text[stmtDeleteEnd + 1] === '\n'
    ) {
        stmtDeleteEnd += 2;
    }

    const pieces = [
        { end: stmtDeleteEnd, start: stmtNode.start, text: '' },
        ...refSpans.map((r) => ({
            end: r.end,
            start: r.start,
            text: replacement,
        })),
    ].sort((a, b) => b.start - a.start);

    let candidate = doc.text;
    for (const p of pieces) {
        candidate =
            candidate.slice(0, p.start) + p.text + candidate.slice(p.end);
    }
    if (!isValidShoreline(candidate)) {
        return null;
    }

    const formatted = await formatShorelineText(candidate, settings).catch(
        () => candidate,
    );
    return {
        edit: versionedWorkspaceEdit(
            doc,
            minimalTextEdits(doc.lines, doc.text, formatted),
        ),
        kind: 'refactor.inline.variable',
        title: `Inline variable '${ident.name}'`,
    };
}
