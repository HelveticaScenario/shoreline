import { fileURLToPath } from 'node:url';
import type { ModuleSchema } from '@modular/core';
import type { InlayHint, Range } from 'vscode-languageserver-protocol';
import {
    SpanMapFeature,
    type CallLikeExpression,
    type Expression as RemoteExpression,
    type Node as RemoteNode,
} from 'typescript-7/ast';
import { TypeFlags } from 'typescript-7/async';
import {
    dottedName,
    isIdentifier,
    isNode,
    projectOriginalPosition,
    propertyName,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import {
    chooseOutput,
    paramTypeClass,
} from '../shared/dsl/outputResolutionRule';
import {
    findRemoteCallAtSpan,
    findRemoteNodeBySpan,
    offsetRangeFromLspRange,
    withTimeout,
    type OpenDocumentState,
} from './lspHelpers';
import type { RunOutputHintRecord } from './protocol';
import type { TscBridge } from './tscBridge';

interface ArgCandidate {
    argNode: ShorelineNode;
    callNode: ShorelineNode;
    argIndex: number;
    paramName?: string;
    expectedSignalType?: string;
    expectsMono?: boolean;
}

/**
 * Computes Shoreline inline hints (`._cv`, `._gate`, `._trig`, `.mono()`) within
 * `range` using a single batched `API.fromLSPConnection` query, falling back to
 * `runRecords` when the static type is `any` or ambiguous.
 */
export async function computeInlayHints(
    doc: OpenDocumentState,
    range: Range,
    bridge: TscBridge,
    schemas: readonly ModuleSchema[],
    runRecords: readonly RunOutputHintRecord[],
): Promise<InlayHint[]> {
    const reqSpan = offsetRangeFromLspRange(doc.lines, range);
    const hints: InlayHint[] = [];
    const seenPositions = new Set<number>();

    const schemaByName = new Map(schemas.map((s) => [s.name, s]));
    const multiOutputSchemas = schemas.filter(
        (s) => s.outputs && s.outputs.length > 1,
    );

    const candidates: ArgCandidate[] = [];
    walkAst(doc.parsed.program, (node) => {
        if (node.end < reqSpan.start || node.start > reqSpan.end) {
            return false;
        }
        if (node.type !== 'CallExpression' || !isNode(node.callee)) {
            return;
        }
        const callee = dottedName(node.callee);
        const method =
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed &&
            isIdentifier(node.callee.property)
                ? node.callee.property.name
                : null;
        const schema =
            (callee ? schemaByName.get(callee) : undefined) ??
            (method ? schemaByName.get(`$${method}`) : undefined);
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        const positionalArgs = schema?.positionalArgs ?? [];
        const signalParamByName = new Map(
            (schema?.signalParams ?? []).map((p) => [p.name, p]),
        );

        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (!isNode(arg)) {
                continue;
            }
            if (
                arg.type === 'ObjectExpression' &&
                Array.isArray(arg.properties)
            ) {
                for (const prop of arg.properties) {
                    if (
                        isNode(prop) &&
                        prop.type === 'Property' &&
                        isNode(prop.value)
                    ) {
                        const pName = propertyName(prop);
                        const pSchema = pName
                            ? signalParamByName.get(pName)
                            : undefined;
                        candidates.push({
                            argIndex: i,
                            argNode: prop.value,
                            callNode: node,
                            expectedSignalType: pSchema?.paramType,
                            expectsMono: pSchema?.fold ?? false,
                            paramName: pName ?? undefined,
                        });
                    }
                }
                continue;
            }
            const posName = positionalArgs[i]?.name;
            const pSchema = posName
                ? signalParamByName.get(posName)
                : undefined;
            candidates.push({
                argIndex: i,
                argNode: arg,
                callNode: node,
                expectedSignalType: pSchema?.paramType,
                expectsMono: pSchema?.fold ?? false,
                paramName: posName,
            });
        }
    });

    const api = await bridge.getApi();
    if (api && candidates.length > 0 && multiOutputSchemas.length > 0) {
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
                    const resolved: {
                        candidate: ArgCandidate;
                        remoteNode: RemoteNode;
                        remoteCall: CallLikeExpression | null;
                    }[] = [];

                    for (const c of candidates) {
                        const vStart = projectOriginalPosition(
                            doc.lowered.spanMap,
                            c.argNode.start,
                            SpanMapFeature.InlayHints,
                        );
                        const vEnd = projectOriginalPosition(
                            doc.lowered.spanMap,
                            c.argNode.end - 1,
                            SpanMapFeature.InlayHints,
                        );
                        if (vStart === null || vEnd === null) {
                            continue;
                        }
                        const rNode = findRemoteNodeBySpan(
                            sourceFile,
                            vStart,
                            vEnd + 1,
                        );
                        if (!rNode) {
                            continue;
                        }
                        const callVStart = projectOriginalPosition(
                            doc.lowered.spanMap,
                            c.callNode.start,
                            SpanMapFeature.InlayHints,
                        );
                        const callVEnd = projectOriginalPosition(
                            doc.lowered.spanMap,
                            c.callNode.end - 1,
                            SpanMapFeature.InlayHints,
                        );
                        const rCall =
                            callVStart !== null && callVEnd !== null
                                ? findRemoteCallAtSpan(
                                      sourceFile,
                                      callVStart,
                                      callVEnd + 1,
                                  )
                                : null;
                        resolved.push({
                            candidate: c,
                            remoteCall: rCall,
                            remoteNode: rNode,
                        });
                    }

                    if (resolved.length === 0) {
                        return;
                    }

                    let typesPromise: Promise<
                        Awaited<ReturnType<typeof checker.getTypeAtLocation>>
                    >;
                    let ctxPromises: Promise<
                        Awaited<ReturnType<typeof checker.getContextualType>>
                    >[];
                    {
                        using _batch = api.batchContext();
                        typesPromise = checker.getTypeAtLocation(
                            resolved.map((r) => r.remoteNode),
                        );
                        ctxPromises = resolved.map((r) =>
                            r.remoteCall && !r.candidate.paramName
                                ? checker.getContextualTypeForArgumentAtIndex(
                                      r.remoteCall,
                                      r.candidate.argIndex,
                                  )
                                : checker.getContextualType(
                                      r.remoteNode as RemoteExpression,
                                  ),
                        );
                    }
                    const [types, ctxTypes] = await Promise.all([
                        typesPromise,
                        Promise.all(ctxPromises),
                    ]);

                    for (let i = 0; i < resolved.length; i++) {
                        const { candidate } = resolved[i];
                        const type = types[i];
                        if (
                            !type ||
                            (type.flags &
                                (TypeFlags.Any | TypeFlags.Unknown)) !==
                                0
                        ) {
                            continue;
                        }
                        for (const schema of multiOutputSchemas) {
                            const propCheck = await Promise.all(
                                schema.outputs.map((o) =>
                                    checker.getPropertyOfType(type, o.name),
                                ),
                            );
                            if (!propCheck.every(Boolean)) {
                                continue;
                            }
                            let targetType = candidate.expectedSignalType;
                            if (!targetType && ctxTypes[i]) {
                                const ctxSym = await ctxTypes[i]!.getSymbol();
                                const ctxName =
                                    ctxSym?.name?.toLowerCase() ?? '';
                                if (ctxName.includes('gate')) {
                                    targetType = 'gate';
                                } else if (ctxName.includes('trig')) {
                                    targetType = 'trig';
                                }
                            }
                            const chosen = chooseOutput(
                                schema.outputs,
                                paramTypeClass(targetType),
                            );
                            const defaultOut =
                                schema.outputs.find((o) => o.default)?.name ??
                                schema.outputs[0].name;
                            if (chosen && chosen !== defaultOut) {
                                const endPos = candidate.argNode.end;
                                if (!seenPositions.has(endPos)) {
                                    seenPositions.add(endPos);
                                    hints.push({
                                        kind: 1,
                                        label: `.${chosen}`,
                                        paddingLeft: false,
                                        paddingRight: false,
                                        position: doc.lines.positionAt(endPos),
                                    });
                                }
                            }
                            break;
                        }
                    }
                } finally {
                    await snapshot.dispose();
                }
            })(),
            1500,
            undefined,
        );
    }

    for (const rec of runRecords) {
        const offset =
            rec.offset ??
            doc.lines.offsetAt(
                Math.max(0, rec.line - 1),
                Math.max(0, rec.column - 1),
            );
        if (
            offset < reqSpan.start ||
            offset > reqSpan.end ||
            seenPositions.has(offset)
        ) {
            continue;
        }
        seenPositions.add(offset);
        hints.push({
            kind: 1,
            label: rec.label,
            paddingLeft: false,
            paddingRight: false,
            position: doc.lines.positionAt(offset),
        });
    }

    return hints;
}
