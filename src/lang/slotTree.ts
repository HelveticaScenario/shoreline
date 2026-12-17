import {
    isIdentifier,
    isTrackStatement,
    type Identifier,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
    type TrackStatement,
} from './ast';
import { collapsedCommentSpan } from './controls/bindingGroups';
import type { PatchDialect } from './dialect';
import { dotMember, unwrapAssertions } from './nodeQueries';
import type { BrokenStatement, ParseResult } from './parser';
import { buildScopes, type ScopeIndex } from './scope';
import { sl2ConstBinding, sl2GlobalCall } from './sl2TopLevel';
import { parseTrackLabel } from './trackLabels';
import { trackMixerOf } from './trackTypes';
import { validateShorelineAst, type ValidationResult } from './validator';
import { walkAst } from './walk';

export type PatchSlotKind =
    | 'const'
    | 'track'
    | 'group'
    | 'bus'
    | 'globalSetting'
    | 'globalCall'
    | 'type'
    | 'broken';

/** Whether `kind` represents a mixer track (`track`, `group`, or `bus`). */
export function isTrackSlotKind(kind: PatchSlotKind): boolean {
    return kind === 'track' || kind === 'group' || kind === 'bus';
}

export type SlotValidity =
    | 'valid'
    | 'syntax_error'
    | 'validation_error'
    | 'upstream_error';

export interface SlotDependencies {
    /** Hard dependencies on top-level `const` slot IDs (`const:<name>`). */
    readonly consts: readonly string[];
    /** Type-only dependencies on top-level `type`/`interface` slot IDs (`type:<name>`). */
    readonly types: readonly string[];
    /** Symbolic `TrackTap` references to top-level track slot IDs (`track:<name>`). */
    readonly trackTaps: readonly string[];
    /** Parent `$group` track slot ID (`track:<groupName>`) when label has `$group`. */
    readonly groupParent: string | null;
    /** Symbolic `$bus` track slot IDs referenced in `.track({ sends })`. */
    readonly busSends: readonly string[];
}

export interface PatchSlotNode {
    /** Canonical slot ID (`const:x`, `track:bass`, `setting:$setTempo`, `call:console.log#0`, `type:T`, `broken:0`). */
    readonly id: string;
    readonly kind: PatchSlotKind;
    /** Top-level declared name for `const`, `track`/`group`/`bus`, `type`, or recovered broken decl; null otherwise. */
    readonly name: string | null;
    /** Exact AST or broken span in source UTF-16 offsets. */
    readonly span: SourceSpan;
    /** Span including attached leading `// @collapsed` directives. */
    readonly fullSpan: SourceSpan;
    /** Exact source slice (`source.slice(span.start, span.end)`). */
    readonly sourceText: string;
    /** Strict top-level statement, or null for broken spans. */
    readonly node: Statement | null;
    /** Non-null when this slot came from a `BrokenStatement` span. */
    readonly broken: BrokenStatement | null;
    /** Direct outgoing dependencies. */
    readonly deps: SlotDependencies;
    /** Syntax, validation, and extra slot-blocking diagnostics attributed to this slot. */
    readonly diagnostics: readonly ShorelineDiagnostic[];
    /** Validity after transitive upstream hard-dependency error propagation. */
    readonly validity: SlotValidity;
    /** Upstream `const` slot IDs causing `upstream_error`; empty otherwise. */
    readonly upstreamBlockers: readonly string[];
    /** Index into `validation.validTracks` for valid track/group/bus slots, else null. */
    readonly trackIndex: number | null;
    /** Callee name for `globalSetting` or `globalCall` slots, else null. */
    readonly calleeName: string | null;
}

export interface PatchDocumentTree {
    readonly dialect: PatchDialect;
    readonly source: string;
    readonly parsed: ParseResult;
    readonly validation: ValidationResult;
    /** Top-level slots in source order. */
    readonly slots: readonly PatchSlotNode[];
    /** Slots indexed by canonical `id`. */
    readonly byId: ReadonlyMap<string, PatchSlotNode>;
    /** Top-level value bindings (`const` and `track`/`group`/`bus`) indexed by `name`. */
    readonly byName: ReadonlyMap<string, PatchSlotNode>;
    /** Direct hard dependents (`upstreamConstSlotId -> dependentSlotIds`). */
    readonly hardDependents: ReadonlyMap<string, readonly string[]>;
    /** All transitive hard dependents of `slotId`, in source order. */
    transitiveHardDependents(slotId: string): readonly string[];
    /** All transitive hard upstream `const` dependencies of `slotId`, in source order. */
    transitiveHardDependencies(slotId: string): readonly string[];
    /** The slot enclosing UTF-16 offset `offset`, if any. */
    slotAtOffset(offset: number): PatchSlotNode | null;
}

export interface SlotTreeOptions {
    validation?: ValidationResult;
    /** Additional slot-blocking diagnostics (e.g. `runTable.controlErrors`, `unrunnableForms`). */
    extraDiagnostics?: readonly ShorelineDiagnostic[];
}

/** Global void calls that configure patch-wide settings rather than general side effects. */
export const GLOBAL_SETTING_CALLEES: ReadonlySet<string> = new Set([
    '$setTempo',
    '$setMainGain',
    '$setTimeSignature',
    '$setGroove',
    '$setEndOfChainCb',
]);

const MISSING_NAME = '✖';
const BROKEN_CONST_RE = /^const\s+([A-Za-z_$][\w$]*)\b/;
const BROKEN_LABEL_RE = /^([A-Za-z_$][\w$]*)\s*:(?!=)/;

interface RawPiece {
    start: number;
    end: number;
    node: Statement | null;
    broken: BrokenStatement | null;
}

interface DraftSlot {
    id: string;
    kind: PatchSlotKind;
    name: string | null;
    span: SourceSpan;
    fullSpan: SourceSpan;
    sourceText: string;
    node: Statement | null;
    broken: BrokenStatement | null;
    trackIndex: number | null;
    calleeName: string | null;
    diagnostics: ShorelineDiagnostic[];
    deps: SlotDependencies;
    initialValidity: Exclude<SlotValidity, 'upstream_error'>;
}

function recoverBrokenIdentity(
    source: string,
    broken: BrokenStatement,
    looseStatements: readonly Statement[],
): { kind: 'const' | 'track'; name: string } | null {
    for (const stmt of looseStatements) {
        if (isTrackStatement(stmt) && stmt.name.value !== MISSING_NAME) {
            return { kind: 'track', name: stmt.name.value };
        }
        if (
            stmt.type === 'VariableDeclaration' &&
            stmt.kind === 'const' &&
            stmt.declarations.length >= 1
        ) {
            const decl = stmt.declarations[0];
            if (isIdentifier(decl.id) && decl.id.name !== MISSING_NAME) {
                return { kind: 'const', name: decl.id.name };
            }
        }
    }
    const text = source.slice(broken.start, broken.end).trimStart();
    const constMatch = BROKEN_CONST_RE.exec(text);
    if (constMatch) {
        return { kind: 'const', name: constMatch[1] };
    }
    const labelMatch = BROKEN_LABEL_RE.exec(text);
    if (labelMatch) {
        const parsed = parseTrackLabel(labelMatch[1]);
        if (!('error' in parsed)) {
            return { kind: 'track', name: parsed.name };
        }
    }
    return null;
}

function uniqueId(base: string, used: Set<string>): string {
    if (!used.has(base)) {
        used.add(base);
        return base;
    }
    let n = 1;
    while (used.has(`${base}#${n}`)) {
        n += 1;
    }
    const candidate = `${base}#${n}`;
    used.add(candidate);
    return candidate;
}

/** Collects `Identifier` nodes inside `.track({ sends: ... })` of a track body. */
function sendIdentifierNodes(track: TrackStatement): Set<Identifier> {
    const found = new Set<Identifier>();
    let cur: ShorelineNode = unwrapAssertions(track.body);
    while (cur.type === 'CallExpression') {
        const member = dotMember(cur.callee);
        if (!member) {
            break;
        }
        if (member.name === 'scope') {
            cur = unwrapAssertions(member.object);
            continue;
        }
        if (member.name === 'track' && cur.arguments.length >= 1) {
            const arg = unwrapAssertions(cur.arguments[0]);
            if (arg.type === 'ObjectExpression') {
                for (const prop of arg.properties) {
                    if (prop.type !== 'Property') {
                        continue;
                    }
                    const key = prop.key;
                    const isSends =
                        !prop.computed &&
                        ((isIdentifier(key) && key.name === 'sends') ||
                            (key.type === 'Literal' && key.value === 'sends'));
                    if (isSends) {
                        walkAst(prop.value, (node) => {
                            if (isIdentifier(node)) {
                                found.add(node);
                            }
                        });
                    }
                }
            }
        }
        break;
    }
    return found;
}

function collectSlotDeps(
    slot: DraftSlot,
    scopes: ScopeIndex,
    constSlotIdByName: ReadonlyMap<string, string>,
    trackSlotIdByName: ReadonlyMap<string, string>,
    typeSlotIdByName: ReadonlyMap<string, string>,
): SlotDependencies {
    if (!slot.node || slot.broken) {
        return {
            busSends: [],
            consts: [],
            groupParent: null,
            trackTaps: [],
            types: [],
        };
    }

    const consts = new Set<string>();
    const types = new Set<string>();
    const trackTaps = new Set<string>();
    const busSends = new Set<string>();
    let groupParent: string | null = null;

    let sendIds: Set<Identifier> | null = null;
    if (isTrackStatement(slot.node)) {
        const group = slot.node.label.parsed.group;
        if (group !== null) {
            groupParent = trackSlotIdByName.get(group) ?? `track:${group}`;
        }
        sendIds = sendIdentifierNodes(slot.node);
    }

    // Walk the body/initializer of the slot so the slot's own declaration
    // identifier is never treated as a self-reference.
    const rootToWalk: ShorelineNode | null = isTrackStatement(slot.node)
        ? slot.node.body
        : (sl2ConstBinding(slot.node)?.init ??
          (slot.node.type === 'TSTypeAliasDeclaration'
              ? slot.node.typeAnnotation
              : slot.node));

    if (rootToWalk) {
        walkAst(rootToWalk, (node) => {
            if (!isIdentifier(node)) {
                return;
            }
            const meaning = scopes.meaningOf(node);
            if (meaning === null) {
                return;
            }
            if (meaning === 'type') {
                const typeId = typeSlotIdByName.get(node.name);
                if (typeId && typeId !== slot.id) {
                    types.add(typeId);
                }
                return;
            }
            const resolved = scopes.resolve(node);
            if (resolved) {
                if (resolved.scope !== scopes.root) {
                    return;
                }
                if (resolved.kind === 'const') {
                    const targetId = constSlotIdByName.get(resolved.name);
                    if (targetId && targetId !== slot.id) {
                        consts.add(targetId);
                    }
                } else if (resolved.kind === 'track') {
                    const targetId = trackSlotIdByName.get(resolved.name);
                    if (targetId) {
                        if (sendIds?.has(node)) {
                            busSends.add(targetId);
                        } else {
                            trackTaps.add(targetId);
                        }
                    }
                }
                return;
            }
            // Unresolved value identifier: link to a recovered broken top-level
            // `const` or track of the same name so upstream errors propagate.
            const brokenConstId = constSlotIdByName.get(node.name);
            if (brokenConstId && brokenConstId !== slot.id) {
                consts.add(brokenConstId);
                return;
            }
            const brokenTrackId = trackSlotIdByName.get(node.name);
            if (brokenTrackId) {
                if (sendIds?.has(node)) {
                    busSends.add(brokenTrackId);
                } else {
                    trackTaps.add(brokenTrackId);
                }
            }
        });
    }

    // Also capture type references on `const name: Type = ...` annotations.
    const constBinding = sl2ConstBinding(slot.node);
    const typeAnnotation = (
        constBinding?.id as { typeAnnotation?: ShorelineNode } | undefined
    )?.typeAnnotation;
    if (typeAnnotation) {
        walkAst(typeAnnotation, (node) => {
            if (isIdentifier(node) && scopes.meaningOf(node) === 'type') {
                const typeId = typeSlotIdByName.get(node.name);
                if (typeId && typeId !== slot.id) {
                    types.add(typeId);
                }
            }
        });
    }

    return {
        busSends: [...busSends],
        consts: [...consts],
        groupParent,
        trackTaps: [...trackTaps],
        types: [...types],
    };
}

function attributeDiagnostic(
    diag: ShorelineDiagnostic,
    drafts: readonly DraftSlot[],
): void {
    const exact = drafts.find(
        (slot) => slot.span.start <= diag.start && diag.start < slot.span.end,
    );
    if (exact) {
        exact.diagnostics.push(diag);
        return;
    }
    const overlapping = drafts.find(
        (slot) => diag.start <= slot.span.end && diag.end >= slot.span.start,
    );
    if (overlapping) {
        overlapping.diagnostics.push(diag);
        return;
    }
    // Edge case: diagnostic at EOF or whitespace directly after a slot.
    let nearest: DraftSlot | null = null;
    for (const slot of drafts) {
        if (slot.span.start <= diag.start) {
            nearest = slot;
        }
    }
    (nearest ?? drafts[0])?.diagnostics.push(diag);
}

/**
 * Builds the active top-level slot tree and dependency graph for a parsed
 * Shoreline document.
 */
export function buildPatchDocumentTree(
    parsed: ParseResult,
    options: SlotTreeOptions = {},
): PatchDocumentTree {
    const validation = options.validation ?? validateShorelineAst(parsed);
    const scopes = buildScopes(parsed.program);
    const { broken, comments, dialect, program, source } = parsed;

    const trackIndexByNode = new Map<TrackStatement, number>(
        validation.validTracks.map((track, idx) => [track, idx]),
    );

    const pieces: RawPiece[] = [
        ...broken.map((span) => ({
            broken: span,
            end: span.end,
            node: null,
            start: span.start,
        })),
        ...program.body
            .filter(
                ({ start }) =>
                    !broken.some((b) => b.start <= start && start < b.end),
            )
            .map((node) => ({
                broken: null,
                end: node.end,
                node,
                start: node.start,
            })),
    ];
    pieces.sort((a, b) => a.start - b.start);

    const usedIds = new Set<string>();
    const drafts: DraftSlot[] = [];
    let brokenCounter = 0;

    for (const piece of pieces) {
        const span: SourceSpan = { end: piece.end, start: piece.start };
        const sourceText = source.slice(span.start, span.end);

        if (piece.broken) {
            const looseInSpan = program.body.filter(
                (stmt) =>
                    stmt.start >= piece.broken!.start &&
                    stmt.start < piece.broken!.end,
            );
            const recovered = recoverBrokenIdentity(
                source,
                piece.broken,
                looseInSpan,
            );
            const kind: PatchSlotKind = recovered?.kind ?? 'broken';
            const name = recovered?.name ?? null;
            const rawId = recovered
                ? `${recovered.kind}:${recovered.name}`
                : `broken:${brokenCounter++}`;
            const id = uniqueId(rawId, usedIds);
            drafts.push({
                broken: piece.broken,
                calleeName: null,
                deps: {
                    busSends: [],
                    consts: [],
                    groupParent: null,
                    trackTaps: [],
                    types: [],
                },
                diagnostics: [],
                fullSpan: span,
                id,
                initialValidity: 'syntax_error',
                kind,
                name,
                node: null,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        const stmt = piece.node!;
        if (isTrackStatement(stmt)) {
            const name = stmt.label.parsed.name;
            const mixer = trackMixerOf(stmt.body, scopes);
            const kind: PatchSlotKind =
                mixer === 'bus' ? 'bus' : mixer === 'group' ? 'group' : 'track';
            const id = uniqueId(`track:${name}`, usedIds);
            const collapsed = collapsedCommentSpan(source, comments, stmt);
            const fullSpan: SourceSpan = collapsed
                ? { end: span.end, start: Math.min(collapsed.start, span.start) }
                : span;
            drafts.push({
                broken: null,
                calleeName: null,
                deps: {
                    busSends: [],
                    consts: [],
                    groupParent: null,
                    trackTaps: [],
                    types: [],
                },
                diagnostics: [],
                fullSpan,
                id,
                initialValidity: 'valid',
                kind,
                name,
                node: stmt,
                sourceText,
                span,
                trackIndex: trackIndexByNode.get(stmt) ?? null,
            });
            continue;
        }

        const constBinding = sl2ConstBinding(stmt);
        if (constBinding) {
            const id = uniqueId(`const:${constBinding.name}`, usedIds);
            const collapsed = collapsedCommentSpan(
                source,
                comments,
                constBinding.declaration,
            );
            const fullSpan: SourceSpan = collapsed
                ? { end: span.end, start: Math.min(collapsed.start, span.start) }
                : span;
            drafts.push({
                broken: null,
                calleeName: null,
                deps: {
                    busSends: [],
                    consts: [],
                    groupParent: null,
                    trackTaps: [],
                    types: [],
                },
                diagnostics: [],
                fullSpan,
                id,
                initialValidity: 'valid',
                kind: 'const',
                name: constBinding.name,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        const globalCall = sl2GlobalCall(stmt, scopes);
        if (globalCall) {
            const isSetting = GLOBAL_SETTING_CALLEES.has(globalCall.calleeName);
            const prefix = isSetting ? 'setting' : 'call';
            const id = uniqueId(`${prefix}:${globalCall.calleeName}`, usedIds);
            drafts.push({
                broken: null,
                calleeName: globalCall.calleeName,
                deps: {
                    busSends: [],
                    consts: [],
                    groupParent: null,
                    trackTaps: [],
                    types: [],
                },
                diagnostics: [],
                fullSpan: span,
                id,
                initialValidity: 'valid',
                kind: isSetting ? 'globalSetting' : 'globalCall',
                name: null,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        if (
            stmt.type === 'TSTypeAliasDeclaration' ||
            stmt.type === 'TSInterfaceDeclaration'
        ) {
            const typeName = stmt.id.name;
            const id = uniqueId(`type:${typeName}`, usedIds);
            drafts.push({
                broken: null,
                calleeName: null,
                deps: {
                    busSends: [],
                    consts: [],
                    groupParent: null,
                    trackTaps: [],
                    types: [],
                },
                diagnostics: [],
                fullSpan: span,
                id,
                initialValidity: 'valid',
                kind: 'type',
                name: typeName,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        // Any other top-level statement (e.g. disallowed `let`, `for`, bare `;`).
        const id = uniqueId(`broken:${brokenCounter++}`, usedIds);
        drafts.push({
            broken: null,
            calleeName: null,
            deps: {
                busSends: [],
                consts: [],
                groupParent: null,
                trackTaps: [],
                types: [],
            },
            diagnostics: [],
            fullSpan: span,
            id,
            initialValidity: 'validation_error',
            kind: 'broken',
            name: null,
            node: stmt,
            sourceText,
            span,
            trackIndex: null,
        });
    }

    // Attribute syntax, validation, and extra blocking diagnostics to slots.
    const allDiagnostics = [
        ...validation.diagnostics,
        ...(options.extraDiagnostics ?? []),
    ];
    for (const diag of allDiagnostics) {
        attributeDiagnostic(diag, drafts);
    }
    for (const draft of drafts) {
        if (draft.initialValidity === 'valid' && draft.diagnostics.length > 0) {
            draft.initialValidity = 'validation_error';
        }
    }

    // Build lookup maps for dependency wiring.
    const constSlotIdByName = new Map<string, string>();
    const trackSlotIdByName = new Map<string, string>();
    const typeSlotIdByName = new Map<string, string>();
    for (const draft of drafts) {
        if (!draft.name) {
            continue;
        }
        if (draft.kind === 'const' && !constSlotIdByName.has(draft.name)) {
            constSlotIdByName.set(draft.name, draft.id);
        } else if (
            isTrackSlotKind(draft.kind) &&
            !trackSlotIdByName.has(draft.name)
        ) {
            trackSlotIdByName.set(draft.name, draft.id);
        } else if (draft.kind === 'type' && !typeSlotIdByName.has(draft.name)) {
            typeSlotIdByName.set(draft.name, draft.id);
        }
    }

    const draftById = new Map<string, DraftSlot>();
    const orderById = new Map<string, number>();
    drafts.forEach((draft, idx) => {
        draftById.set(draft.id, draft);
        orderById.set(draft.id, idx);
    });

    for (const draft of drafts) {
        draft.deps = collectSlotDeps(
            draft,
            scopes,
            constSlotIdByName,
            trackSlotIdByName,
            typeSlotIdByName,
        );
    }

    // Build reverse hard-dependency map (`constSlotId -> direct dependents`).
    const hardDependentsMut = new Map<string, string[]>();
    for (const draft of drafts) {
        for (const depId of draft.deps.consts) {
            let list = hardDependentsMut.get(depId);
            if (!list) {
                list = [];
                hardDependentsMut.set(depId, list);
            }
            list.push(draft.id);
        }
    }

    const sortByOrder = (ids: Iterable<string>): string[] =>
        [...ids].sort(
            (a, b) => (orderById.get(a) ?? 0) - (orderById.get(b) ?? 0),
        );

    const reachable = (
        startId: string,
        nextOf: (id: string) => readonly string[] | undefined,
    ): string[] => {
        const visited = new Set<string>();
        const stack = [...(nextOf(startId) ?? [])];
        while (stack.length > 0) {
            const cur = stack.pop()!;
            if (visited.has(cur) || cur === startId) {
                continue;
            }
            visited.add(cur);
            for (const next of nextOf(cur) ?? []) {
                if (!visited.has(next)) {
                    stack.push(next);
                }
            }
        }
        return sortByOrder(visited);
    };

    const collectUpstreamBlockers = (startId: string): string[] =>
        reachable(startId, (id) => draftById.get(id)?.deps.consts).filter(
            (id) => draftById.get(id)?.initialValidity !== 'valid',
        );

    const slots: PatchSlotNode[] = drafts.map((draft) => {
        const blockers =
            draft.initialValidity === 'valid'
                ? collectUpstreamBlockers(draft.id)
                : [];
        const validity: SlotValidity =
            draft.initialValidity !== 'valid'
                ? draft.initialValidity
                : blockers.length > 0
                  ? 'upstream_error'
                  : 'valid';
        return {
            broken: draft.broken,
            calleeName: draft.calleeName,
            deps: draft.deps,
            diagnostics: draft.diagnostics,
            fullSpan: draft.fullSpan,
            id: draft.id,
            kind: draft.kind,
            name: draft.name,
            node: draft.node,
            sourceText: draft.sourceText,
            span: draft.span,
            trackIndex: draft.trackIndex,
            upstreamBlockers: blockers,
            validity,
        };
    });

    const byId = new Map<string, PatchSlotNode>();
    const byName = new Map<string, PatchSlotNode>();
    for (const slot of slots) {
        byId.set(slot.id, slot);
        if (
            slot.name &&
            (slot.kind === 'const' || isTrackSlotKind(slot.kind)) &&
            !byName.has(slot.name)
        ) {
            byName.set(slot.name, slot);
        }
    }

    const transitiveHardDependents = (slotId: string): readonly string[] =>
        reachable(slotId, (id) => hardDependentsMut.get(id));

    const transitiveHardDependencies = (slotId: string): readonly string[] =>
        reachable(slotId, (id) => byId.get(id)?.deps.consts);

    const slotAtOffset = (offset: number): PatchSlotNode | null =>
        slots.find(
            (slot) =>
                slot.fullSpan.start <= offset && offset <= slot.fullSpan.end,
        ) ?? null;

    return {
        byId,
        byName,
        dialect,
        hardDependents: hardDependentsMut,
        parsed,
        slotAtOffset,
        slots,
        source,
        transitiveHardDependencies,
        transitiveHardDependents,
        validation,
    };
}
