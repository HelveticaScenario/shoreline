import { fileURLToPath } from 'node:url';
import type { CodeAction } from 'vscode-languageserver-protocol';
import { SpanMap, SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags } from 'typescript-7/async';
import {
    LineIndex,
    findInnermostNodeAt,
    isIdentifier,
    projectOriginalPosition,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import { computeInlineVariableRefactor } from './inlineVariable';
import {
    BATCH_TIMEOUT_MS,
    RENAME_AT_POSITION_COMMAND,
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

const EXTRACTABLE_EXPRESSION_TYPES = new Set([
    'CallExpression',
    'MemberExpression',
    'BinaryExpression',
    'LogicalExpression',
    'ConditionalExpression',
    'UnaryExpression',
    'ArrayExpression',
    'ObjectExpression',
    'ArrowFunctionExpression',
    'TemplateLiteral',
    'TaggedTemplateExpression',
    'Literal',
    'NewExpression',
]);

const STATEMENT_NODES = new Set([
    'ExpressionStatement',
    'VariableDeclaration',
    'ReturnStatement',
    'IfStatement',
    'ForStatement',
    'ForInStatement',
    'ForOfStatement',
    'WhileStatement',
    'DoWhileStatement',
    'TrackStatement',
    'ThrowStatement',
]);

function uniqueName(base: string, taken: ReadonlySet<string>): string {
    if (!taken.has(base)) {
        return base;
    }
    for (let i = 1; i < 1000; i++) {
        const candidate = `${base}${i}`;
        if (!taken.has(candidate)) {
            return candidate;
        }
    }
    return `${base}_1`;
}

function enclosingStatement(
    ancestors: readonly ShorelineNode[],
): ShorelineNode | null {
    for (let i = ancestors.length - 1; i >= 0; i--) {
        if (STATEMENT_NODES.has(ancestors[i].type)) {
            return ancestors[i];
        }
    }
    return null;
}

/**
 * Computes Shoreline Refactors (`refactor.extract.constant`,
 * `refactor.extract.function`, `refactor.inline.variable`) using Stage 1 AST,
 * `API.fromLSPConnection`, and Prettier.
 */
export async function computeRefactors(
    doc: OpenDocumentState,
    sel: { start: number; end: number },
    bridge: TscBridge,
    settings: ShorelineLspSettings,
): Promise<CodeAction[]> {
    const actions: CodeAction[] = [];
    const hit = findInnermostNodeAt(doc.parsed.program, sel.start);
    if (!hit) {
        return actions;
    }

    const chain = [...hit.ancestors, hit.node];
    let targetExpr: ShorelineNode | null = null;
    for (let i = chain.length - 1; i >= 0; i--) {
        const n = chain[i];
        if (
            n.start <= sel.start &&
            sel.end <= n.end &&
            EXTRACTABLE_EXPRESSION_TYPES.has(n.type) &&
            !(sel.start === sel.end && n.type === 'Identifier')
        ) {
            targetExpr = n;
            break;
        }
    }

    const stmt = enclosingStatement(chain);
    const exprText = targetExpr
        ? doc.text.slice(targetExpr.start, targetExpr.end)
        : '';

    const api = await bridge.getApi();
    const inScopeNames = new Set<string>();
    const freeVars: string[] = [];

    if (api && targetExpr && stmt) {
        await withTimeout(
            (async () => {
                const file = fileURLToPath(doc.virtualUri);
                const snapshot = await api.getCurrentLanguageServerSnapshot();
                try {
                    const project =
                        await snapshot.getDefaultProjectForFile(file);
                    const sourceFile =
                        await project?.program.getSourceFile(file);
                    if (
                        !project ||
                        !sourceFile ||
                        sourceFile.text !== doc.lowered.code
                    ) {
                        return;
                    }
                    const { checker } = project;
                    const vPos = projectOriginalPosition(
                        doc.lowered.spanMap,
                        stmt.start,
                        SpanMapFeature.Completion,
                    );
                    const idNodes: {
                        name: string;
                        start: number;
                        end: number;
                    }[] = [];
                    walkAst(targetExpr, (n, p, key) => {
                        if (
                            isIdentifier(n) &&
                            !(
                                p?.type === 'MemberExpression' &&
                                key === 'property' &&
                                !p.computed
                            ) &&
                            !(
                                p?.type === 'Property' &&
                                key === 'key' &&
                                !p.computed
                            )
                        ) {
                            idNodes.push({
                                end: n.end,
                                name: n.name,
                                start: n.start,
                            });
                        }
                    });

                    const candidateIds: {
                        name: string;
                        rNode: NonNullable<
                            ReturnType<typeof findRemoteNodeBySpan>
                        >;
                    }[] = [];
                    const seenId = new Set<string>();
                    for (const id of idNodes) {
                        if (
                            seenId.has(id.name) ||
                            id.name.startsWith('$') ||
                            doc.lowered.validation.validTrackByName.has(id.name)
                        ) {
                            continue;
                        }
                        const idVStart = projectOriginalPosition(
                            doc.lowered.spanMap,
                            id.start,
                            SpanMapFeature.Definition,
                        );
                        const idVEnd = projectOriginalPosition(
                            doc.lowered.spanMap,
                            id.end - 1,
                            SpanMapFeature.Definition,
                        );
                        if (idVStart === null || idVEnd === null) {
                            continue;
                        }
                        const rNode = findRemoteNodeBySpan(
                            sourceFile,
                            idVStart,
                            idVEnd + 1,
                        );
                        if (rNode) {
                            seenId.add(id.name);
                            candidateIds.push({ name: id.name, rNode });
                        }
                    }

                    // Issue scope + symbol lookups in ONE flushed batch!
                    let scopePromise: ReturnType<
                        typeof checker.getSymbolsInScope
                    > | null = null;
                    let symsPromise: ReturnType<
                        typeof checker.getSymbolAtLocation
                    > | null = null;
                    {
                        using _batch = api.batchContext();
                        if (vPos !== null) {
                            scopePromise = checker.getSymbolsInScope(
                                { document: file, position: vPos },
                                SymbolFlags.Value,
                            );
                        }
                        if (candidateIds.length > 0) {
                            symsPromise = checker.getSymbolAtLocation(
                                candidateIds.map((c) => c.rNode),
                            );
                        }
                    }

                    const [scopeSyms, resolvedSyms] = await Promise.all([
                        scopePromise ?? Promise.resolve([]),
                        symsPromise ?? Promise.resolve([]),
                    ]);
                    for (const s of scopeSyms) {
                        inScopeNames.add(s.name);
                    }
                    const symsArray = Array.isArray(resolvedSyms)
                        ? resolvedSyms
                        : [];
                    for (let i = 0; i < candidateIds.length; i++) {
                        const sym = symsArray[i];
                        const decls = sym?.declarations ?? [];
                        let isLocalOutside = false;
                        for (const d of decls) {
                            if (d.path !== sourceFile.path) {
                                continue;
                            }
                            const resolvedDecl = await d.resolve(project);
                            if (!resolvedDecl) {
                                continue;
                            }
                            const slice = sourceFile.text.slice(
                                resolvedDecl.pos,
                                resolvedDecl.end,
                            );
                            const trimStart =
                                resolvedDecl.pos +
                                (slice.length - slice.trimStart().length);
                            const orig =
                                doc.lowered.spanMap.virtualToOriginalPosition(
                                    trimStart,
                                );
                            if (
                                !SpanMap.isNone(orig.fidelity) &&
                                (orig.position < targetExpr.start ||
                                    orig.position >= targetExpr.end)
                            ) {
                                isLocalOutside = true;
                                break;
                            }
                        }
                        if (isLocalOutside) {
                            freeVars.push(candidateIds[i].name);
                        }
                    }
                } finally {
                    await snapshot.dispose();
                }
            })(),
            BATCH_TIMEOUT_MS,
            undefined,
        );
    }

    if (targetExpr && stmt && exprText.trim().length > 0) {
        const constName = uniqueName('extracted', inScopeNames);
        const before = doc.text.slice(0, stmt.start);
        const middle =
            doc.text.slice(stmt.start, targetExpr.start) +
            constName +
            doc.text.slice(targetExpr.end);
        const candidate = `${before}const ${constName} = ${exprText}\n${middle}`;
        if (isValidShoreline(candidate)) {
            const formatted = await formatShorelineText(
                candidate,
                settings,
            ).catch(() => candidate);
            const fLines = new LineIndex(formatted);
            const declIdx = formatted.indexOf(`const ${constName}`);
            const namePos = fLines.positionAt(
                declIdx >= 0 ? declIdx + 6 : stmt.start + 6,
            );
            actions.push({
                command: {
                    arguments: [doc.uri, namePos.line, namePos.character],
                    command: RENAME_AT_POSITION_COMMAND,
                    title: 'Rename extracted constant',
                },
                edit: versionedWorkspaceEdit(
                    doc,
                    minimalTextEdits(doc.lines, doc.text, formatted),
                ),
                kind: 'refactor.extract.constant',
                title: 'Extract to constant',
            });
        }

        const fnName = uniqueName('extractedFn', inScopeNames);
        const paramList = freeVars.join(', ');
        const fnMiddle =
            doc.text.slice(stmt.start, targetExpr.start) +
            `${fnName}(${paramList})` +
            doc.text.slice(targetExpr.end);
        const fnCandidate = `${before}function ${fnName}(${paramList}) {\n    return ${exprText}\n}\n${fnMiddle}`;
        if (isValidShoreline(fnCandidate)) {
            const formatted = await formatShorelineText(
                fnCandidate,
                settings,
            ).catch(() => fnCandidate);
            const fLines = new LineIndex(formatted);
            const declIdx = formatted.indexOf(`function ${fnName}`);
            const namePos = fLines.positionAt(
                declIdx >= 0 ? declIdx + 9 : stmt.start + 9,
            );
            actions.push({
                command: {
                    arguments: [doc.uri, namePos.line, namePos.character],
                    command: RENAME_AT_POSITION_COMMAND,
                    title: 'Rename extracted function',
                },
                edit: versionedWorkspaceEdit(
                    doc,
                    minimalTextEdits(doc.lines, doc.text, formatted),
                ),
                kind: 'refactor.extract.function',
                title: 'Extract to function',
            });
        }
    }

    if (
        isIdentifier(hit.node) &&
        !doc.lowered.validation.validTrackByName.has(hit.node.name)
    ) {
        const inlineAction = await computeInlineVariableRefactor(
            doc,
            hit.node,
            bridge,
            settings,
        );
        if (inlineAction) {
            actions.push(inlineAction);
        }
    }

    return actions;
}
