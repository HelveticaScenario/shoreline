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
import { dotMember, isFunction, unwrapAssertions } from './nodeQueries';
import type { BrokenStatement, ParseResult } from './parser';
import { buildScopes, type ScopeIndex } from './scope';
import { patternNames } from './scopeNames';
import { sl2ConstBinding, sl2GlobalCall } from './sl2TopLevel';
import { parseTrackLabel } from './trackLabels';
import { trackMixerOf } from './trackTypes';
import {
    declaresTypesOnly,
    validateShorelineAst,
    type ValidationResult,
} from './validator';
import { walkAst } from './walk';

export type PatchSlotKind =
    | 'const'
    | 'statement'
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
    'valid' | 'syntax_error' | 'validation_error' | 'upstream_error';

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
    /** All top-level value binding names declared by this slot (e.g. `['a', 'b']` for `const { a, b } = ...`). */
    readonly declaredNames?: readonly string[];
    /** Upstream `const`/declaration slot IDs mutated by this slot (directly or via called functions). */
    readonly mutatedConsts?: readonly string[];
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
const BROKEN_DECL_RE =
    /^(?:(?:async\s+)?function\s*\*?|(?:abstract\s+)?class|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)\b/;
const BROKEN_LABEL_RE = /^([A-Za-z_$][\w$]*)\s*:(?!=)/;

const MUTATING_METHODS: ReadonlySet<string> = new Set([
    'clear',
    'copyWithin',
    'delete',
    'fill',
    'pop',
    'push',
    'reverse',
    'set',
    'shift',
    'sort',
    'splice',
    'unshift',
]);

const OBJECT_MUTATING_GLOBALS: ReadonlySet<string> = new Set([
    'Object.assign',
    'Object.defineProperties',
    'Object.defineProperty',
    'Object.freeze',
    'Object.seal',
    'Object.setPrototypeOf',
    'Reflect.deleteProperty',
    'Reflect.set',
]);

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
    declaredNames: string[];
    mutatedConsts: string[];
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

function isAmbientDeclaration(stmt: Statement): boolean {
    return Boolean((stmt as { declare?: boolean }).declare);
}

function isTypeOnlyTopLevel(stmt: Statement): boolean {
    if (
        declaresTypesOnly(stmt) ||
        stmt.type === 'TSDeclareFunction' ||
        stmt.type === 'EmptyStatement'
    ) {
        return true;
    }
    return isAmbientDeclaration(stmt);
}

/** Extracts all top-level runtime value binding names declared by `stmt`. */
export function extractTopLevelDeclaredNames(stmt: Statement): string[] {
    if (isTypeOnlyTopLevel(stmt)) {
        return [];
    }
    const seen = new Set<string>();
    const push = (name: string) => {
        if (name !== MISSING_NAME) {
            seen.add(name);
        }
    };
    if (stmt.type === 'VariableDeclaration') {
        for (const decl of stmt.declarations) {
            for (const id of patternNames(decl.id)) {
                push(id.name);
            }
        }
        return [...seen];
    }
    if (
        (stmt.type === 'FunctionDeclaration' ||
            stmt.type === 'ClassDeclaration' ||
            stmt.type === 'TSEnumDeclaration') &&
        stmt.id &&
        isIdentifier(stmt.id)
    ) {
        push(stmt.id.name);
        return [...seen];
    }
    if (stmt.type === 'TSModuleDeclaration' && isIdentifier(stmt.id)) {
        push(stmt.id.name);
        return [...seen];
    }
    return [];
}

function nestedRootVarsIn(span: SourceSpan, scopes: ScopeIndex): string[] {
    const out: string[] = [];
    for (const [name, binding] of scopes.root.bindings) {
        if (binding.kind !== 'var') {
            continue;
        }
        const decls = scopes.declarationsOf(binding);
        if (decls.some((d) => d.start >= span.start && d.end <= span.end)) {
            out.push(name);
        }
    }
    return out;
}

/** Root identifier at the base of a member chain (e.g. `cfg.a.b` -> `cfg`). */
function rootObjectIdentifier(node: ShorelineNode): Identifier | null {
    let cur: ShorelineNode = unwrapAssertions(node);
    while (cur.type === 'MemberExpression') {
        cur = unwrapAssertions(cur.object);
    }
    return isIdentifier(cur) ? cur : null;
}

function collectPatternRootIdentifiers(
    node: ShorelineNode | null | undefined,
    out: Identifier[],
): void {
    if (!node) {
        return;
    }
    const un = unwrapAssertions(node);
    if (isIdentifier(un)) {
        out.push(un);
        return;
    }
    if (un.type === 'MemberExpression') {
        const root = rootObjectIdentifier(un);
        if (root) {
            out.push(root);
        }
        return;
    }
    if (un.type === 'AssignmentPattern') {
        collectPatternRootIdentifiers(un.left, out);
    } else if (un.type === 'RestElement') {
        collectPatternRootIdentifiers(un.argument, out);
    } else if (un.type === 'ArrayPattern') {
        for (const el of un.elements) {
            collectPatternRootIdentifiers(el, out);
        }
    } else if (un.type === 'ObjectPattern') {
        for (const prop of un.properties) {
            if (prop.type === 'RestElement') {
                collectPatternRootIdentifiers(prop.argument, out);
            } else if (prop.type === 'Property') {
                collectPatternRootIdentifiers(prop.value, out);
            }
        }
    }
}

interface EffectSummary {
    mutated: Set<string>;
    called: Set<string>;
    calledWithRootArgs: Map<string, Set<string>>;
    mutatesParam: boolean;
    read: Set<string>;
}

/**
 * Analyzes root value bindings mutated, called, and read inside `root`.
 * When `skipDefiningFunctions` is true, function definitions themselves
 * (`function bump() { cfg.x = 1 }` or `const bump = () => { ... }`) are not
 * treated as immediately mutating `cfg` until `bump()` is called, while
 * callbacks passed to tracks/HOFs (`$bus`, `$group`, `$super`, `.forEach`, IIFEs)
 * are still walked so their reads and mutations are captured.
 */
function analyzeEffects(
    root: ShorelineNode,
    scopes: ScopeIndex,
    skipDefiningFunctions: boolean,
    paramNames?: ReadonlySet<string>,
): EffectSummary {
    const mutated = new Set<string>();
    const called = new Set<string>();
    const calledWithRootArgs = new Map<string, Set<string>>();
    const read = new Set<string>();
    let mutatesParam = false;

    const unwrappedRoot = unwrapAssertions(root);
    if (skipDefiningFunctions && isFunction(unwrappedRoot)) {
        return { called, calledWithRootArgs, mutated, mutatesParam, read };
    }

    const recordRoot = (id: Identifier | null, target: Set<string>): void => {
        if (!id) {
            return;
        }
        const resolved = scopes.resolve(id);
        if (
            resolved &&
            resolved.scope === scopes.root &&
            resolved.kind !== 'track' &&
            resolved.kind !== 'inline'
        ) {
            target.add(resolved.name);
        }
    };

    const recordMutationTarget = (id: Identifier | null): void => {
        if (!id) {
            return;
        }
        if (paramNames?.has(id.name)) {
            const resolved = scopes.resolve(id);
            if (resolved && resolved.scope !== scopes.root) {
                mutatesParam = true;
            }
        }
        recordRoot(id, mutated);
    };

    const walkRoots: ShorelineNode[] = [];
    if (skipDefiningFunctions && unwrappedRoot.type === 'VariableDeclaration') {
        for (const decl of unwrappedRoot.declarations) {
            if (decl.init && !isFunction(unwrapAssertions(decl.init))) {
                walkRoots.push(decl.init);
            }
        }
    } else {
        walkRoots.push(root);
    }

    for (const subRoot of walkRoots) {
        walkAst(subRoot, (node) => {
            if (isIdentifier(node)) {
                const meaning = scopes.meaningOf(node);
                if (meaning !== null && meaning !== 'type') {
                    recordRoot(node, read);
                }
                return;
            }
            if (node.type === 'AssignmentExpression') {
                const ids: Identifier[] = [];
                collectPatternRootIdentifiers(node.left, ids);
                for (const id of ids) {
                    recordMutationTarget(id);
                }
                if (
                    skipDefiningFunctions &&
                    node.operator === '=' &&
                    isFunction(unwrapAssertions(node.right))
                ) {
                    const leftId = unwrapAssertions(node.left);
                    if (isIdentifier(leftId)) {
                        const resolved = scopes.resolve(leftId);
                        if (
                            resolved &&
                            resolved.scope === scopes.root &&
                            resolved.kind !== 'track' &&
                            resolved.kind !== 'inline'
                        ) {
                            return false;
                        }
                    }
                }
                return;
            }
            if (node.type === 'UpdateExpression') {
                recordMutationTarget(rootObjectIdentifier(node.argument));
                return;
            }
            if (node.type === 'UnaryExpression' && node.operator === 'delete') {
                recordMutationTarget(rootObjectIdentifier(node.argument));
                return;
            }
            if (
                (node.type === 'ForInStatement' ||
                    node.type === 'ForOfStatement') &&
                node.left.type !== 'VariableDeclaration'
            ) {
                const ids: Identifier[] = [];
                collectPatternRootIdentifiers(node.left, ids);
                for (const id of ids) {
                    recordMutationTarget(id);
                }
                return;
            }
            if (node.type === 'CallExpression') {
                const callee = unwrapAssertions(node.callee);
                if (isIdentifier(callee)) {
                    recordRoot(callee, called);
                    const resolved = scopes.resolve(callee);
                    if (
                        resolved &&
                        resolved.scope === scopes.root &&
                        resolved.kind !== 'track' &&
                        resolved.kind !== 'inline'
                    ) {
                        for (const arg of node.arguments) {
                            const argRoot = rootObjectIdentifier(arg);
                            if (argRoot) {
                                const argResolved = scopes.resolve(argRoot);
                                if (
                                    argResolved &&
                                    argResolved.scope === scopes.root &&
                                    argResolved.kind !== 'track' &&
                                    argResolved.kind !== 'inline'
                                ) {
                                    let set = calledWithRootArgs.get(
                                        resolved.name,
                                    );
                                    if (!set) {
                                        set = new Set();
                                        calledWithRootArgs.set(
                                            resolved.name,
                                            set,
                                        );
                                    }
                                    set.add(argResolved.name);
                                }
                            }
                        }
                    }
                } else {
                    const mem = dotMember(callee);
                    if (mem) {
                        const base = rootObjectIdentifier(mem.object);
                        const qualified =
                            base && isIdentifier(base)
                                ? `${base.name}.${mem.name}`
                                : null;
                        if (
                            qualified &&
                            OBJECT_MUTATING_GLOBALS.has(qualified) &&
                            scopes.resolve(base!) === null &&
                            node.arguments.length >= 1
                        ) {
                            recordMutationTarget(
                                rootObjectIdentifier(node.arguments[0]),
                            );
                        } else if (MUTATING_METHODS.has(mem.name)) {
                            recordMutationTarget(base);
                        }
                    }
                }
            }
        });
    }

    return { called, calledWithRootArgs, mutated, mutatesParam, read };
}

function recoverBrokenIdentity(
    source: string,
    broken: BrokenStatement,
    looseStatements: readonly Statement[],
): { kind: 'const' | 'track'; name: string; declaredNames?: string[] } | null {
    for (const stmt of looseStatements) {
        if (isTrackStatement(stmt) && stmt.name.value !== MISSING_NAME) {
            return { kind: 'track', name: stmt.name.value };
        }
        const names = extractTopLevelDeclaredNames(stmt);
        if (names.length > 0) {
            return {
                declaredNames: names,
                kind: 'const',
                name: names[0],
            };
        }
    }
    const text = source.slice(broken.start, broken.end).trimStart();
    const declMatch = BROKEN_DECL_RE.exec(text);
    if (declMatch) {
        return {
            declaredNames: [declMatch[1]],
            kind: 'const',
            name: declMatch[1],
        };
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
                if (resolved.kind === 'track') {
                    const targetId = trackSlotIdByName.get(resolved.name);
                    if (targetId) {
                        if (sendIds?.has(node)) {
                            busSends.add(targetId);
                        } else {
                            trackTaps.add(targetId);
                        }
                    }
                } else if (resolved.kind !== 'inline') {
                    const targetId = constSlotIdByName.get(resolved.name);
                    if (targetId && targetId !== slot.id) {
                        consts.add(targetId);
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
    let typeCounter = 0;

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
            const declaredNames =
                kind === 'const'
                    ? (recovered?.declaredNames ?? (name ? [name] : []))
                    : [];
            const rawId = recovered
                ? recovered.kind === 'const' && declaredNames.length > 1
                    ? `const:${declaredNames.join(',')}`
                    : `${recovered.kind}:${recovered.name}`
                : `broken:${brokenCounter++}`;
            const id = uniqueId(rawId, usedIds);
            drafts.push({
                broken: piece.broken,
                calleeName: null,
                declaredNames,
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
                mutatedConsts: [],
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
                ? {
                      end: span.end,
                      start: Math.min(collapsed.start, span.start),
                  }
                : span;
            drafts.push({
                broken: null,
                calleeName: null,
                declaredNames: [],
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
                mutatedConsts: [],
                name,
                node: stmt,
                sourceText,
                span,
                trackIndex: trackIndexByNode.get(stmt) ?? null,
            });
            continue;
        }

        if (isTypeOnlyTopLevel(stmt)) {
            const typeName =
                (stmt.type === 'TSTypeAliasDeclaration' ||
                    stmt.type === 'TSInterfaceDeclaration') &&
                isIdentifier(stmt.id)
                    ? stmt.id.name
                    : null;
            const id = uniqueId(
                typeName ? `type:${typeName}` : `type:#${typeCounter++}`,
                usedIds,
            );
            drafts.push({
                broken: null,
                calleeName: null,
                declaredNames: [],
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
                mutatedConsts: [],
                name: typeName,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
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
                ? {
                      end: span.end,
                      start: Math.min(collapsed.start, span.start),
                  }
                : span;
            drafts.push({
                broken: null,
                calleeName: null,
                declaredNames: [constBinding.name],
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
                mutatedConsts: [],
                name: constBinding.name,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        const declaredNames = extractTopLevelDeclaredNames(stmt);
        if (declaredNames.length > 0) {
            const id = uniqueId(`const:${declaredNames.join(',')}`, usedIds);
            const collapsed =
                stmt.type === 'VariableDeclaration'
                    ? collapsedCommentSpan(source, comments, stmt)
                    : null;
            const fullSpan: SourceSpan = collapsed
                ? {
                      end: span.end,
                      start: Math.min(collapsed.start, span.start),
                  }
                : span;
            drafts.push({
                broken: null,
                calleeName: null,
                declaredNames,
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
                mutatedConsts: [],
                name: declaredNames[0],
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
                declaredNames: [],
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
                mutatedConsts: [],
                name: null,
                node: stmt,
                sourceText,
                span,
                trackIndex: null,
            });
            continue;
        }

        // General top-level imperative JS/TS statement (`if`, `for`, `while`,
        // assignments, property mutations, user function calls, etc.).
        // Anchor the ID to hoisted `var`s or mutated/called/read root bindings
        // so inserting an unrelated statement above never shifts this slot's ID.
        const nestedVars = nestedRootVarsIn(span, scopes);
        const stmtEff = analyzeEffects(stmt, scopes, true);
        const stmtKey =
            nestedVars.length > 0
                ? [...nestedVars].sort().join(',')
                : stmtEff.mutated.size > 0
                  ? [...stmtEff.mutated].sort().join(',')
                  : stmtEff.called.size > 0
                    ? [...stmtEff.called].sort().join(',')
                    : stmtEff.read.size > 0
                      ? [...stmtEff.read].sort()[0]
                      : 'top';
        const id = uniqueId(`stmt:${stmtKey}`, usedIds);
        drafts.push({
            broken: null,
            calleeName: null,
            declaredNames: nestedVars,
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
            kind: 'statement',
            mutatedConsts: [],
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
        if (
            draft.kind === 'const' ||
            (draft.kind === 'statement' && draft.declaredNames.length > 0)
        ) {
            const names =
                draft.declaredNames.length > 0
                    ? draft.declaredNames
                    : draft.name
                      ? [draft.name]
                      : [];
            for (const bindingName of names) {
                if (!constSlotIdByName.has(bindingName)) {
                    constSlotIdByName.set(bindingName, draft.id);
                }
            }
        } else if (
            draft.name &&
            isTrackSlotKind(draft.kind) &&
            !trackSlotIdByName.has(draft.name)
        ) {
            trackSlotIdByName.set(draft.name, draft.id);
        } else if (
            draft.name &&
            draft.kind === 'type' &&
            !typeSlotIdByName.has(draft.name)
        ) {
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

    // Mutation-aware dependency edges:
    // 1. Collect per-function body effects for top-level functions (`function f() {}`,
    //    `const f = () => {}`, or reassigned `let` bindings `f = () => {}`) so
    //    calling `f()` propagates its mutations/reads.
    const fnEffects = new Map<string, EffectSummary>();
    const mergeFnEffect = (name: string, next: EffectSummary): void => {
        const prev = fnEffects.get(name);
        if (!prev) {
            fnEffects.set(name, next);
            return;
        }
        for (const m of next.mutated) {
            prev.mutated.add(m);
        }
        for (const c of next.called) {
            prev.called.add(c);
        }
        for (const r of next.read) {
            prev.read.add(r);
        }
        if (next.mutatesParam) {
            prev.mutatesParam = true;
        }
        for (const [calleeName, args] of next.calledWithRootArgs) {
            let existing = prev.calledWithRootArgs.get(calleeName);
            if (!existing) {
                existing = new Set();
                prev.calledWithRootArgs.set(calleeName, existing);
            }
            for (const argName of args) {
                existing.add(argName);
            }
        }
    };
    const collectFnParams = (
        params: readonly ShorelineNode[] | undefined,
    ): Set<string> => {
        const names = new Set<string>();
        if (params) {
            for (const p of params) {
                for (const id of patternNames(p)) {
                    names.add(id.name);
                }
            }
        }
        return names;
    };
    for (const draft of drafts) {
        if (
            !draft.node ||
            draft.broken ||
            draft.kind === 'type' ||
            isTrackSlotKind(draft.kind)
        ) {
            continue;
        }
        if (
            draft.kind === 'const' &&
            draft.node.type === 'FunctionDeclaration' &&
            draft.node.id &&
            isIdentifier(draft.node.id)
        ) {
            mergeFnEffect(
                draft.node.id.name,
                analyzeEffects(
                    draft.node.body,
                    scopes,
                    false,
                    collectFnParams(draft.node.params),
                ),
            );
            continue;
        }
        if (
            draft.kind === 'const' &&
            draft.node.type === 'VariableDeclaration'
        ) {
            for (const decl of draft.node.declarations) {
                if (
                    isIdentifier(decl.id) &&
                    decl.init &&
                    isFunction(unwrapAssertions(decl.init))
                ) {
                    const fnNode = unwrapAssertions(decl.init) as {
                        body?: ShorelineNode;
                        params?: ShorelineNode[];
                    };
                    if (fnNode.body) {
                        mergeFnEffect(
                            decl.id.name,
                            analyzeEffects(
                                fnNode.body,
                                scopes,
                                false,
                                collectFnParams(fnNode.params),
                            ),
                        );
                    }
                }
            }
        }
        // Also capture reassigned root `let`/`var` function bindings (`f = () => ...`).
        walkAst(draft.node, (node) => {
            if (
                node.type === 'AssignmentExpression' &&
                node.operator === '=' &&
                isFunction(unwrapAssertions(node.right))
            ) {
                const leftId = unwrapAssertions(node.left);
                if (isIdentifier(leftId)) {
                    const resolved = scopes.resolve(leftId);
                    if (
                        resolved &&
                        resolved.scope === scopes.root &&
                        resolved.kind !== 'track' &&
                        resolved.kind !== 'inline' &&
                        constSlotIdByName.has(resolved.name)
                    ) {
                        const fnNode = unwrapAssertions(node.right) as {
                            body?: ShorelineNode;
                            params?: ShorelineNode[];
                        };
                        if (fnNode.body) {
                            mergeFnEffect(
                                resolved.name,
                                analyzeEffects(
                                    fnNode.body,
                                    scopes,
                                    false,
                                    collectFnParams(fnNode.params),
                                ),
                            );
                        }
                    }
                }
            }
        });
    }

    // Propagate function-body reads & mutations transitively across root calls.
    let fnFixedPoint = true;
    while (fnFixedPoint) {
        fnFixedPoint = false;
        for (const eff of fnEffects.values()) {
            for (const calleeName of [...eff.called]) {
                const target = fnEffects.get(calleeName);
                if (!target) {
                    continue;
                }
                for (const m of target.mutated) {
                    if (!eff.mutated.has(m)) {
                        eff.mutated.add(m);
                        fnFixedPoint = true;
                    }
                }
                for (const r of target.read) {
                    if (!eff.read.has(r)) {
                        eff.read.add(r);
                        fnFixedPoint = true;
                    }
                }
                for (const c of target.called) {
                    if (!eff.called.has(c)) {
                        eff.called.add(c);
                        fnFixedPoint = true;
                    }
                }
                if (target.mutatesParam) {
                    const rootArgs = eff.calledWithRootArgs.get(calleeName);
                    if (rootArgs) {
                        for (const argName of rootArgs) {
                            if (!eff.mutated.has(argName)) {
                                eff.mutated.add(argName);
                                fnFixedPoint = true;
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Walk top-level slots in source order: whenever slot M mutates root binding
    //    `x` (directly or via calling a mutating function), every later slot R that
    //    reads `x` (directly or via calling a function reading `x`) depends on M.
    const mutatorsByBinding = new Map<string, string[]>();
    for (const draft of drafts) {
        if (!draft.node || draft.broken || draft.kind === 'type') {
            continue;
        }
        const walkRoot: ShorelineNode = isTrackStatement(draft.node)
            ? draft.node.body
            : (sl2ConstBinding(draft.node)?.init ?? draft.node);
        const top = analyzeEffects(walkRoot, scopes, true);
        const effectiveReads = new Set<string>(top.read);
        const effectiveMutations = new Set<string>(top.mutated);
        for (const calleeName of top.called) {
            const fnEff = fnEffects.get(calleeName);
            if (!fnEff) {
                continue;
            }
            for (const r of fnEff.read) {
                effectiveReads.add(r);
            }
            for (const m of fnEff.mutated) {
                effectiveMutations.add(m);
            }
            if (fnEff.mutatesParam) {
                const rootArgs = top.calledWithRootArgs.get(calleeName);
                if (rootArgs) {
                    for (const argName of rootArgs) {
                        effectiveMutations.add(argName);
                    }
                }
            }
        }

        const extraDeps = new Set<string>(draft.deps.consts);
        for (const readName of effectiveReads) {
            const mutators = mutatorsByBinding.get(readName);
            if (!mutators) {
                continue;
            }
            for (const mId of mutators) {
                if (mId !== draft.id) {
                    extraDeps.add(mId);
                }
            }
        }
        if (extraDeps.size !== draft.deps.consts.length) {
            draft.deps = { ...draft.deps, consts: [...extraDeps] };
        }

        // Only record mutations for non-track top-level statements & declarations
        // (excluding bindings owned by this slot itself).
        if (!isTrackStatement(draft.node)) {
            const mutatedTargets = new Set<string>(effectiveMutations);
            if (draft.kind === 'statement') {
                for (const declName of draft.declaredNames) {
                    if (constSlotIdByName.get(declName) !== draft.id) {
                        mutatedTargets.add(declName);
                    }
                }
            }
            const mutatedConstIds = new Set<string>();
            for (const mutatedName of mutatedTargets) {
                const ownerSlotId = constSlotIdByName.get(mutatedName);
                if (ownerSlotId === draft.id) {
                    continue;
                }
                if (ownerSlotId) {
                    mutatedConstIds.add(ownerSlotId);
                }
                let list = mutatorsByBinding.get(mutatedName);
                if (!list) {
                    list = [];
                    mutatorsByBinding.set(mutatedName, list);
                }
                if (!list.includes(draft.id)) {
                    list.push(draft.id);
                }
            }
            if (mutatedConstIds.size > 0) {
                draft.mutatedConsts = [...mutatedConstIds];
            }
        }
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
            ...(draft.declaredNames.length > 0
                ? { declaredNames: draft.declaredNames }
                : {}),
            ...(draft.mutatedConsts.length > 0
                ? { mutatedConsts: draft.mutatedConsts }
                : {}),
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
        if (slot.kind === 'const') {
            const names =
                slot.declaredNames && slot.declaredNames.length > 0
                    ? slot.declaredNames
                    : slot.name
                      ? [slot.name]
                      : [];
            for (const bindingName of names) {
                if (!byName.has(bindingName)) {
                    byName.set(bindingName, slot);
                }
            }
        } else if (
            slot.name &&
            isTrackSlotKind(slot.kind) &&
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
