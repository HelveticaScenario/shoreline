import { fileURLToPath } from 'node:url';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import {
    SpanMap,
    type Node as RemoteNode,
    type TypeNode,
} from 'typescript-7/ast';
import {
    isIdentifier as isRemoteIdentifier,
    isTypeReferenceNode,
    isVariableStatement,
} from 'typescript-7/ast/is';
import {
    SymbolFlags,
    TypeFlags,
    type Checker,
    type Type,
} from 'typescript-7/async';
import { LineIndex, SL_TAP_TYPE } from '@shoreline/lang';
import {
    BATCH_TIMEOUT_MS,
    rangeFromOffsets,
    withTimeout,
    type OpenDocumentState,
} from './lspHelpers';
import type { TscBridge } from './tscBridge';

export type TrackKind = 'group' | 'bus' | 'track' | 'unknown';

function trackBindingFromStatement(
    statement: RemoteNode,
): { name: string; value: TypeNode } | null {
    if (!isVariableStatement(statement)) {
        return null;
    }
    const [declaration] = statement.declarationList.declarations;
    const type = declaration?.type;
    if (
        !declaration ||
        !isRemoteIdentifier(declaration.name) ||
        !type ||
        !isTypeReferenceNode(type) ||
        !isRemoteIdentifier(type.typeName) ||
        type.typeName.text !== SL_TAP_TYPE ||
        type.typeArguments?.length !== 1
    ) {
        return null;
    }
    return { name: declaration.name.text, value: type.typeArguments[0] };
}

async function resolveTrackKind(
    checker: Checker,
    type: Type,
): Promise<TrackKind> {
    if (type.flags & TypeFlags.Any) {
        return 'unknown';
    }
    if (type.isTypeReference() && (await type.getSymbol())?.name === 'Track') {
        const args = await checker.getTypeArguments(type);
        if (args[0]) {
            type = args[0];
        }
    }
    const parts = type.isIntersectionType()
        ? ((await type.getTypes()) ?? [])
        : [type];
    const names = await Promise.all(
        parts.map(async (part) => (await part.getSymbol())?.name),
    );
    const has = (...signals: string[]) =>
        names.some((n) => n !== undefined && signals.includes(n));
    if (has('GroupSignal', 'RangedGroupSignal', 'GroupTap')) {
        return 'group';
    }
    if (has('BusSignal', 'RangedBusSignal', 'BusTap')) {
        return 'bus';
    }
    return 'track';
}

/**
 * Computes type-dependent Shoreline semantic diagnostics via `API.fromLSPConnection`:
 * global shadowing, soloed bus, bus-in-group, and non-group `$group` suffix.
 */
export async function computeShorelineSemanticDiagnostics(
    doc: OpenDocumentState,
    bridge: TscBridge,
    libPath: string,
): Promise<Diagnostic[]> {
    const validTracks = doc.lowered.validation.validTracks;
    if (validTracks.length === 0) {
        return [];
    }
    const api = await bridge.getApi();
    if (!api) {
        return [];
    }

    return withTimeout(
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
                    return [];
                }
                const { checker } = project;
                const wanted = new Set(validTracks.map((t) => t.name.value));
                const kinds = new Map<string, TrackKind>();
                const takenGlobals = new Set<string>();

                const boundTracks: {
                    name: string;
                    typePromise: Promise<Type>;
                }[] = [];
                let globalSymsPromise: Promise<readonly unknown[]>;
                {
                    using _batch = api.batchContext();
                    for (const stmt of sourceFile.statements) {
                        const binding = trackBindingFromStatement(stmt);
                        if (binding && wanted.has(binding.name)) {
                            boundTracks.push({
                                name: binding.name,
                                typePromise: checker.getTypeFromTypeNode(
                                    binding.value,
                                ),
                            });
                        }
                    }
                    globalSymsPromise = Promise.all(
                        validTracks.map((track) =>
                            checker.resolveName(
                                track.name.value,
                                SymbolFlags.Value,
                                { document: libPath, position: 0 },
                            ),
                        ),
                    );
                }
                const [resolvedTypes, globalSyms] = await Promise.all([
                    Promise.all(boundTracks.map((b) => b.typePromise)),
                    globalSymsPromise,
                ]);
                for (let i = 0; i < validTracks.length; i++) {
                    if (globalSyms[i]) {
                        takenGlobals.add(validTracks[i].name.value);
                    }
                }
                await Promise.all(
                    boundTracks.map(async (b, i) => {
                        kinds.set(
                            b.name,
                            await resolveTrackKind(checker, resolvedTypes[i]),
                        );
                    }),
                );

                const diagnostics: Diagnostic[] = [];
                for (const track of validTracks) {
                    const name = track.name.value;
                    if (takenGlobals.has(name)) {
                        diagnostics.push({
                            code: 'SL2001',
                            message: `${name} is already taken, so this track label cannot bind it`,
                            range: rangeFromOffsets(
                                doc.lines,
                                track.name.start,
                                track.name.end,
                            ),
                            severity: 1,
                            source: 'shoreline',
                        });
                    }
                    const kind = kinds.get(name);
                    if (track.prefix.soloed && kind === 'bus') {
                        diagnostics.push({
                            code: 'SL2002',
                            message: `${name} is a bus, and a bus cannot be soloed`,
                            range: rangeFromOffsets(
                                doc.lines,
                                track.prefix.start,
                                track.prefix.end,
                            ),
                            severity: 1,
                            source: 'shoreline',
                        });
                    }
                    if (track.suffix?.kind === 'group') {
                        const targetName = track.suffix.value;
                        const targetKind = kinds.get(targetName);
                        if (kind === 'bus') {
                            diagnostics.push({
                                code: 'SL2003',
                                message: `${name} is a bus, and a bus cannot play into a group`,
                                range: rangeFromOffsets(
                                    doc.lines,
                                    track.suffix.start,
                                    track.suffix.end,
                                ),
                                severity: 1,
                                source: 'shoreline',
                            });
                        } else if (
                            targetKind !== undefined &&
                            targetKind !== 'group' &&
                            targetKind !== 'unknown'
                        ) {
                            diagnostics.push({
                                code: 'SL2004',
                                message: `${targetName} is not a group. A group is a track whose signal is $group() or methods chained on it`,
                                range: rangeFromOffsets(
                                    doc.lines,
                                    track.suffix.start,
                                    track.suffix.end,
                                ),
                                severity: 1,
                                source: 'shoreline',
                            });
                        }
                    }
                }
                return diagnostics;
            } finally {
                await snapshot.dispose();
            }
        })(),
        BATCH_TIMEOUT_MS,
        [],
    );
}

/** Checks if `name` collides with a global declaration in `shoreline.d.ts` or ES lib. */
export async function isGlobalNameTaken(
    name: string,
    bridge: TscBridge,
    libPath: string,
): Promise<boolean> {
    const api = await bridge.getApi();
    if (!api) {
        return false;
    }
    return withTimeout(
        (async () => {
            const snapshot = await api.getCurrentLanguageServerSnapshot();
            try {
                const project =
                    await snapshot.getDefaultProjectForFile(libPath);
                if (!project) {
                    return false;
                }
                const sym = await project.checker.resolveName(
                    name,
                    SymbolFlags.Value,
                    { document: libPath, position: 0 },
                );
                return sym !== undefined;
            } finally {
                await snapshot.dispose();
            }
        })(),
        1500,
        false,
    );
}

/**
 * Translates a `tsc --lsp` diagnostic back to Stage 0 `.sl` coordinates and
 * rewrites internal/track/bus error messages into Shoreline terms.
 */
export function mapAndRewriteTsDiagnostic(
    tsDiag: Diagnostic,
    doc: OpenDocumentState,
): Diagnostic | null {
    const virtualLines = new LineIndex(doc.lowered.code);
    const vStart = virtualLines.offsetAt(
        tsDiag.range.start.line,
        tsDiag.range.start.character,
    );
    const vEnd = virtualLines.offsetAt(
        tsDiag.range.end.line,
        tsDiag.range.end.character,
    );
    const mapped = doc.lowered.spanMap.virtualToOriginalSpan({
        end: vEnd,
        pos: vStart,
    });

    if (SpanMap.isNone(mapped.fidelity)) {
        return null;
    }

    // Filter TypeScript implicit-any suggestion hints (TS 7005–7057) since
    // Shoreline intentionally runs with `noImplicitAny: false` for `:=` and untyped callbacks.
    if (
        typeof tsDiag.code === 'number' &&
        tsDiag.code >= 7005 &&
        tsDiag.code <= 7057
    ) {
        return null;
    }

    let message =
        typeof tsDiag.message === 'string'
            ? tsDiag.message
            : tsDiag.message.value;
    if (tsDiag.code === 2588) {
        const match = /Cannot assign to '([^']+)'/.exec(message);
        if (match && doc.lowered.validation.validTrackByName.has(match[1])) {
            message = `Cannot assign to track '${match[1]}'.`;
        }
    }

    if (/__sl_|__SlTap|__SlTrackOptions/.test(message)) {
        message = message
            .replace(/__SlTap<[^>]+>/g, 'TrackTap')
            .replace(/__sl_t\d+/g, 'track')
            .replace(/__sl_track/g, 'track');
    }

    return {
        ...tsDiag,
        message,
        range: rangeFromOffsets(doc.lines, mapped.range.pos, mapped.range.end),
    };
}
