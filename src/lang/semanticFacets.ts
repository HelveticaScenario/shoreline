import {
    isIdentifier,
    isTrackStatement,
    type Expression,
    type ObjectExpression,
    type Property,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
    type TrackStatement,
} from './ast';
import { isPatternTag, stringLiteral } from './astLiterals';
import { isOpenNode, openNode, type OpenNode } from './nodeBase';
import { dotMember, unwrapAssertions } from './nodeQueries';
import { parseShoreline } from './parser';
import { isPlainName } from './prettierQuotes';
import type { PatchSlotNode } from './slotTree';
import {
    canonicalizeTrackLabel,
    labelParts,
    splitTrackPrefix,
    withTrackState,
} from './trackLabels';

/** Separator between a top-level slot ID (`track:kick`) and a sub-slot facet key (`state`, `tr808.kick.tone`). */
export const FACET_SEPARATOR = '::';

export interface ParsedFacetId {
    readonly slotId: string;
    readonly facetKey: string | null;
}

export interface SlotFacet {
    /** Canonical claim/facet ID (e.g. `track:kick::state`, `track:kick::tr808.kick.tone`). */
    readonly facetId: string;
    /** Enclosing top-level slot ID (e.g. `track:kick`). */
    readonly slotId: string;
    /** Sub-slot key after `::`, or null for whole-slot facets. */
    readonly facetKey: string | null;
    /** Short human-readable label (e.g. `mute/solo`, `pattern`, `tone`, `gain`). */
    readonly label: string;
    /** Exact UTF-16 span in the parsed source. */
    readonly span: SourceSpan;
}

export type DirtyFacetKind = 'modified' | 'added' | 'removed' | 'structural';

export interface DirtySlotFacet extends SlotFacet {
    readonly kind: DirtyFacetKind;
}

export interface SlotFacetDiff {
    /** True when the whole slot (or its body expression) could not be aligned structurally. */
    readonly structural: boolean;
    readonly facets: readonly DirtySlotFacet[];
}

export interface SplicedSlotResult {
    /** True when at least one selected dirty facet was spliced onto `committedSource`. */
    readonly changed: boolean;
    /** Resulting `.sl` source for this slot (equals `committedSource` if `!changed`). */
    readonly sourceText: string;
    /** Facet IDs applied in this splice (may include whole `slotId` when fully applied). */
    readonly appliedFacetIds: readonly string[];
    /** Dirty facet IDs that remained unapplied after this splice. */
    readonly remainingFacetIds: readonly string[];
    /** True when the synthesized slot now matches `liveSource` completely. */
    readonly fullyApplied: boolean;
}

/** Splits a claim ID into its top-level slot ID and optional sub-slot facet key. */
export function parseFacetId(claimId: string): ParsedFacetId {
    const idx = claimId.indexOf(FACET_SEPARATOR);
    if (idx === -1) {
        return { facetKey: null, slotId: claimId };
    }
    return {
        facetKey: claimId.slice(idx + FACET_SEPARATOR.length),
        slotId: claimId.slice(0, idx),
    };
}

/** Combines a top-level slot ID and facet key into a canonical facet claim ID. */
export function makeFacetId(slotId: string, facetKey: string): string {
    return `${slotId}${FACET_SEPARATOR}${facetKey}`;
}

/** True when `claimId` is a sub-slot facet under `slotId` (or equals `slotId`). */
export function belongsToSlot(claimId: string, slotId: string): boolean {
    return (
        claimId === slotId || claimId.startsWith(`${slotId}${FACET_SEPARATOR}`)
    );
}

/**
 * True when owning `claimId` covers `targetFacetId` (exact match, whole-slot
 * parent, or ancestor facet prefix).
 */
export function facetCovers(claimId: string, targetFacetId: string): boolean {
    if (claimId === targetFacetId) {
        return true;
    }
    const c = parseFacetId(claimId);
    const t = parseFacetId(targetFacetId);
    if (c.slotId !== t.slotId) {
        return false;
    }
    if (c.facetKey === null) {
        return true;
    }
    if (t.facetKey === null) {
        return false;
    }
    if (c.facetKey === 'body') {
        return t.facetKey !== 'state' && t.facetKey !== 'routing';
    }
    return (
        t.facetKey.startsWith(`${c.facetKey}.`) ||
        t.facetKey.startsWith(`${c.facetKey}/`)
    );
}

/** True when two claim IDs overlap hierarchically and cannot be held simultaneously. */
export function facetsConflict(a: string, b: string): boolean {
    return facetCovers(a, b) || facetCovers(b, a);
}

/** Formats a facet key for compact UI display (e.g. `tr808.kick.tone` -> `tone`). */
export function formatFacetLabel(facetKey: string | null): string {
    if (!facetKey) {
        return 'track';
    }
    if (facetKey === 'state') {
        return 'mute/solo';
    }
    if (facetKey === 'routing') {
        return 'routing';
    }
    if (facetKey === 'body') {
        return 'body';
    }
    const slashParts = facetKey.split('/');
    const tail = slashParts[slashParts.length - 1] ?? facetKey;
    const dotParts = tail.split('.');
    const last = dotParts[dotParts.length - 1] ?? tail;
    if (/^\d+$/.test(last) && dotParts.length >= 2) {
        return dotParts.slice(-2).join('.');
    }
    return last;
}

// ── Canonical AST equality (whitespace/comment/quote invariant) ─────────────

const IGNORED_KEYS = new Set([
    'comments',
    'dialect',
    'end',
    'extra',
    'loc',
    'operatorEnd',
    'operatorStart',
    'range',
    'raw',
    'sourceType',
    'start',
]);

function canonicalExpr(node: OpenNode): unknown {
    if (isTrackStatement(node)) {
        return {
            body: canonicalExpr(openNode(node.body)),
            label: canonicalizeTrackLabel(node.label.raw),
        };
    }
    switch (node.type) {
        case 'Literal': {
            const { bigint, raw, regex, value } = node;
            if (regex) {
                const { flags = '', pattern = raw } = regex as {
                    flags?: string;
                    pattern?: string;
                };
                return { flags: flags.split('').sort().join(''), pattern };
            }
            return typeof bigint === 'string' ? { bigint } : { literal: value };
        }
        case 'ParenthesizedExpression':
            return canonicalExpr(node.expression as OpenNode);
        case 'TemplateLiteral': {
            const quasis = node.quasis as {
                value: { cooked: string | null };
            }[];
            if (quasis.length === 1) {
                return { literal: quasis[0].value.cooked };
            }
            break;
        }
        case 'TaggedTemplateExpression':
            return {
                quasi: canonicalFields(node.quasi as OpenNode),
                tag: canonicalExpr(node.tag as OpenNode),
                type: 'TaggedTemplateExpression',
            };
        default:
            break;
    }
    return canonicalFields(node);
}

function canonicalFields(node: OpenNode): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node).sort()) {
        const value = node[key];
        if (IGNORED_KEYS.has(key) || value === false) {
            continue;
        }
        if (Array.isArray(value)) {
            out[key] = value.map((item) =>
                isOpenNode(item) ? canonicalExpr(item) : item,
            );
        } else if (isOpenNode(value)) {
            if (isPlainName(node, key)) {
                out[key] =
                    value.type === 'Identifier'
                        ? value.name
                        : value.type === 'Literal'
                          ? String(value.value)
                          : canonicalExpr(value);
            } else {
                out[key] = canonicalExpr(value);
            }
        } else {
            out[key] = value;
        }
    }
    return out;
}

function canonicalEqual(a: ShorelineNode, b: ShorelineNode): boolean {
    try {
        return (
            JSON.stringify(canonicalExpr(openNode(a))) ===
            JSON.stringify(canonicalExpr(openNode(b)))
        );
    } catch {
        return false;
    }
}

// ── Fluent chain unwinding ──────────────────────────────────────────────────

type ChainStep =
    | {
          kind: 'call';
          name: string;
          key: string;
          node: ShorelineNode & {
              type: 'CallExpression';
              arguments: ShorelineNode[];
          };
      }
    | {
          kind: 'method';
          name: string;
          key: string;
          node: ShorelineNode & {
              type: 'CallExpression';
              arguments: ShorelineNode[];
          };
          object: ShorelineNode;
          dotStart: number;
      }
    | {
          kind: 'member';
          name: string;
          key: string;
          node: ShorelineNode;
          object: ShorelineNode;
      }
    | {
          kind: 'base';
          name: string;
          key: string;
          node: ShorelineNode;
      };

/** Extracts a dotted `$namespace.fn` base callee name (e.g. `$tr808.kick` -> `tr808.kick`), or null. */
function namespaceCalleeName(callee: ShorelineNode): string | null {
    const parts: string[] = [];
    let cur: ShorelineNode = unwrapAssertions(callee);
    while (cur.type === 'MemberExpression') {
        const member = dotMember(cur);
        if (!member) {
            return null;
        }
        parts.push(member.name);
        cur = unwrapAssertions(member.object);
    }
    if (isIdentifier(cur) && cur.name.startsWith('$')) {
        parts.push(cur.name.slice(1) || '$');
        return parts.reverse().join('.');
    }
    return null;
}

type RawChainStep =
    | Omit<Extract<ChainStep, { kind: 'call' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'method' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'member' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'base' }>, 'key'>;

function assignChainKeys(rawSteps: RawChainStep[]): ChainStep[] {
    const counts = new Map<string, number>();
    return rawSteps.map((step) => {
        const prev = counts.get(step.name) ?? 0;
        const next = prev + 1;
        counts.set(step.name, next);
        const key = next === 1 ? step.name : `${step.name}@${next}`;
        return { ...step, key } as ChainStep;
    });
}

function unwindChain(expr: ShorelineNode): ChainStep[] {
    const raw: RawChainStep[] = [];
    let cur: ShorelineNode = unwrapAssertions(expr);
    while (true) {
        if (cur.type === 'CallExpression') {
            const call = cur as ShorelineNode & {
                type: 'CallExpression';
                callee: ShorelineNode;
                arguments: ShorelineNode[];
            };
            const ns = namespaceCalleeName(call.callee);
            if (ns !== null) {
                raw.push({ kind: 'call', name: ns, node: call });
                break;
            }
            const member = dotMember(call.callee);
            if (member) {
                raw.push({
                    dotStart: member.object.end,
                    kind: 'method',
                    name: member.name,
                    node: call,
                    object: member.object,
                });
                cur = unwrapAssertions(member.object);
                continue;
            }
            if (isIdentifier(call.callee)) {
                raw.push({
                    kind: 'call',
                    name: call.callee.name.replace(/^\$/, '') || '$',
                    node: call,
                });
                break;
            }
            raw.push({ kind: 'base', name: call.type, node: call });
            break;
        }
        const member = dotMember(cur);
        if (member) {
            raw.push({
                kind: 'member',
                name: member.name,
                node: cur,
                object: member.object,
            });
            cur = unwrapAssertions(member.object);
            continue;
        }
        if (cur.type === 'TaggedTemplateExpression' && isPatternTag(cur)) {
            raw.push({ kind: 'base', name: 'pattern', node: cur });
            break;
        }
        raw.push({ kind: 'base', name: cur.type, node: cur });
        break;
    }
    raw.reverse();
    return assignChainKeys(raw);
}

function isSimpleObject(
    node: ShorelineNode,
): node is ObjectExpression & { properties: Property[] } {
    if (node.type !== 'ObjectExpression') {
        return false;
    }
    for (const prop of node.properties) {
        if (prop.type !== 'Property' || prop.computed) {
            return false;
        }
        if (!propertyKeyName(prop)) {
            return false;
        }
    }
    return true;
}

function propertyKeyName(prop: Property): string | null {
    if (prop.computed) {
        return null;
    }
    if (isIdentifier(prop.key)) {
        return prop.key.name;
    }
    const lit = stringLiteral(prop.key);
    return lit ?? null;
}

function isSimpleArray(node: ShorelineNode): node is ShorelineNode & {
    type: 'ArrayExpression';
    elements: (ShorelineNode | null)[];
} {
    if (node.type !== 'ArrayExpression') {
        return false;
    }
    const arr = node as ShorelineNode & {
        type: 'ArrayExpression';
        elements: (ShorelineNode | null)[];
    };
    return arr.elements.every(
        (el) => el !== null && el.type !== 'SpreadElement',
    );
}

function hasSpreadArg(args: readonly ShorelineNode[]): boolean {
    return args.some((a) => a.type === 'SpreadElement');
}

function labelForArgNode(
    callName: string,
    callArgs: readonly ShorelineNode[],
    argIndex: number,
    argNode: ShorelineNode,
    fallbackKey: string,
): string {
    const unwrapped = unwrapAssertions(argNode);
    if (
        unwrapped.type === 'TaggedTemplateExpression' &&
        isPatternTag(unwrapped)
    ) {
        return 'pattern';
    }
    if (
        (callName === 'slider' ||
            callName === 'button' ||
            callName === 'toggle' ||
            callName === 'knob') &&
        argIndex === 1 &&
        callArgs.length >= 1
    ) {
        const controlName = stringLiteral(unwrapAssertions(callArgs[0]));
        if (controlName) {
            return controlName;
        }
    }
    return formatFacetLabel(fallbackKey);
}

function isTrailingWrapperMethod(step: ChainStep): boolean {
    return (
        step.kind === 'method' &&
        (step.name === 'track' || step.name === 'scope')
    );
}

function chainsAlign(
    cSteps: readonly ChainStep[],
    lSteps: readonly ChainStep[],
): boolean {
    if (cSteps.length !== lSteps.length || cSteps.length === 0) {
        return false;
    }
    for (let i = 0; i < cSteps.length; i++) {
        const c = cSteps[i];
        const l = lSteps[i];
        if (c.kind !== l.kind || c.name !== l.name) {
            return false;
        }
        if (c.kind === 'base' && c.node.type !== l.node.type) {
            return false;
        }
    }
    return true;
}

// ── Facet extraction (for offset hit-testing / auto-claim) ──────────────────

function extractExpressionFacets(
    expr: ShorelineNode,
    slotId: string,
    prefix: string,
    out: SlotFacet[],
): void {
    const unwrapped = unwrapAssertions(expr);
    if (isSimpleObject(unwrapped)) {
        for (const prop of unwrapped.properties) {
            const name = propertyKeyName(prop);
            if (!name) {
                continue;
            }
            const propKey = prefix ? `${prefix}.${name}` : name;
            const val = unwrapAssertions(prop.value);
            if (
                isSimpleObject(val) ||
                isSimpleArray(val) ||
                val.type === 'CallExpression' ||
                val.type === 'MemberExpression'
            ) {
                extractExpressionFacets(
                    val,
                    slotId,
                    val.type === 'CallExpression' ||
                        val.type === 'MemberExpression'
                        ? `${propKey}/`
                        : propKey,
                    out,
                );
            } else {
                out.push({
                    facetId: makeFacetId(slotId, propKey),
                    facetKey: propKey,
                    label: name,
                    slotId,
                    span: { end: prop.end, start: prop.start },
                });
            }
        }
        return;
    }

    if (isSimpleArray(unwrapped)) {
        for (let i = 0; i < unwrapped.elements.length; i++) {
            const el = unwrapped.elements[i];
            if (!el) {
                continue;
            }
            const itemKey = prefix ? `${prefix}.${i}` : String(i);
            const val = unwrapAssertions(el);
            if (
                isSimpleObject(val) ||
                isSimpleArray(val) ||
                val.type === 'CallExpression' ||
                val.type === 'MemberExpression'
            ) {
                extractExpressionFacets(
                    val,
                    slotId,
                    val.type === 'CallExpression' ||
                        val.type === 'MemberExpression'
                        ? `${itemKey}/`
                        : itemKey,
                    out,
                );
            } else {
                out.push({
                    facetId: makeFacetId(slotId, itemKey),
                    facetKey: itemKey,
                    label: formatFacetLabel(itemKey),
                    slotId,
                    span: { end: el.end, start: el.start },
                });
            }
        }
        return;
    }

    const steps = unwindChain(unwrapped);
    if (steps.length === 1 && steps[0].kind === 'base') {
        if (prefix) {
            const cleanKey = prefix.endsWith('/')
                ? prefix.slice(0, -1)
                : prefix;
            out.push({
                facetId: makeFacetId(slotId, cleanKey),
                facetKey: cleanKey,
                label:
                    steps[0].name === 'pattern'
                        ? 'pattern'
                        : formatFacetLabel(cleanKey),
                slotId,
                span: { end: unwrapped.end, start: unwrapped.start },
            });
        }
        return;
    }

    const joinStep = (key: string): string => {
        if (!prefix) {
            return key;
        }
        return prefix.endsWith('/') ? `${prefix}${key}` : `${prefix}/${key}`;
    };

    for (const step of steps) {
        if (step.kind === 'base' && step.name === 'pattern') {
            const key = joinStep('pattern');
            out.push({
                facetId: makeFacetId(slotId, key),
                facetKey: key,
                label: 'pattern',
                slotId,
                span: { end: step.node.end, start: step.node.start },
            });
            continue;
        }
        if (step.kind !== 'call' && step.kind !== 'method') {
            continue;
        }
        const args = step.node.arguments;
        const stepKey = joinStep(step.key);
        if (hasSpreadArg(args)) {
            out.push({
                facetId: makeFacetId(slotId, stepKey),
                facetKey: stepKey,
                label: step.name,
                slotId,
                span: { end: step.node.end, start: step.node.start },
            });
            continue;
        }
        const singleObjectArg =
            args.filter((a) => isSimpleObject(unwrapAssertions(a))).length ===
            1;
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            const argUnwrapped = unwrapAssertions(arg);
            if (isSimpleObject(argUnwrapped)) {
                const objPrefix = singleObjectArg ? stepKey : `${stepKey}.${i}`;
                extractExpressionFacets(argUnwrapped, slotId, objPrefix, out);
                continue;
            }
            const argKey = `${stepKey}.${i}`;
            if (isSimpleArray(argUnwrapped)) {
                extractExpressionFacets(argUnwrapped, slotId, argKey, out);
                continue;
            }
            if (
                argUnwrapped.type === 'CallExpression' ||
                argUnwrapped.type === 'MemberExpression'
            ) {
                const beforeLen = out.length;
                extractExpressionFacets(
                    argUnwrapped,
                    slotId,
                    `${argKey}/`,
                    out,
                );
                if (out.length === beforeLen) {
                    out.push({
                        facetId: makeFacetId(slotId, argKey),
                        facetKey: argKey,
                        label: labelForArgNode(step.name, args, i, arg, argKey),
                        slotId,
                        span: { end: arg.end, start: arg.start },
                    });
                }
                continue;
            }
            out.push({
                facetId: makeFacetId(slotId, argKey),
                facetKey: argKey,
                label: labelForArgNode(step.name, args, i, arg, argKey),
                slotId,
                span: { end: arg.end, start: arg.start },
            });
        }
    }
}

function statementRootExpression(stmt: Statement): Expression | null {
    if (isTrackStatement(stmt)) {
        return stmt.body;
    }
    if (stmt.type === 'VariableDeclaration' && stmt.declarations.length === 1) {
        return stmt.declarations[0].init ?? null;
    }
    if (stmt.type === 'ExpressionStatement') {
        return stmt.expression;
    }
    return null;
}

/**
 * Extracts all leaf semantic facets (mute/solo state, routing, patterns,
 * module params, options, slider defaults, EQ/keyframes items) from a valid slot.
 */
export function extractSlotFacets(slot: PatchSlotNode): SlotFacet[] {
    if (!slot.node || slot.broken) {
        return [];
    }
    const out: SlotFacet[] = [];
    if (isTrackStatement(slot.node)) {
        const { label } = slot.node;
        const parts = labelParts(label.raw);
        const stateEnd = label.start + parts.prefixLength + parts.name.length;
        out.push({
            facetId: makeFacetId(slot.id, 'state'),
            facetKey: 'state',
            label: 'mute/solo',
            slotId: slot.id,
            span: { end: stateEnd, start: label.start },
        });
        if (parts.suffix !== null) {
            const dollarIdx = label.raw.indexOf('$', parts.prefixLength);
            if (dollarIdx !== -1) {
                out.push({
                    facetId: makeFacetId(slot.id, 'routing'),
                    facetKey: 'routing',
                    label: 'routing',
                    slotId: slot.id,
                    span: { end: label.end, start: label.start + dollarIdx },
                });
            }
        }
        extractExpressionFacets(slot.node.body, slot.id, '', out);
        return out;
    }
    const expr = statementRootExpression(slot.node);
    if (expr) {
        extractExpressionFacets(expr, slot.id, '', out);
    }
    return out;
}

/**
 * Finds the narrowest claimable facet ID covering `offset` within `slot`.
 * When `committedSlotSource` is provided, dirty facets take precedence so
 * edits inside newly added/modified properties or structural changes resolve
 * to the exact facet that will be spliced on `Cmd+Enter`.
 */
export function findFacetAtOffset(
    slot: PatchSlotNode,
    offset: number,
    committedSlotSource?: string,
): string {
    if (!slot.node || slot.broken) {
        return slot.id;
    }
    if (committedSlotSource !== undefined) {
        const diff = diffSlotFacets(
            committedSlotSource,
            slot.sourceText,
            slot.id,
            slot.span.start,
        );
        let bestDirty: DirtySlotFacet | null = null;
        for (const f of diff.facets) {
            if (offset >= f.span.start && offset <= f.span.end) {
                if (
                    !bestDirty ||
                    f.span.end - f.span.start <
                        bestDirty.span.end - bestDirty.span.start
                ) {
                    bestDirty = f;
                }
            }
        }
        if (bestDirty) {
            return bestDirty.facetId;
        }
        if (diff.facets.length === 1 && diff.structural) {
            return diff.facets[0].facetId;
        }
    }

    if (isTrackStatement(slot.node)) {
        const { label } = slot.node;
        if (offset >= label.start && offset <= label.end) {
            const parts = labelParts(label.raw);
            const dollarIdx = label.raw.indexOf('$', parts.prefixLength);
            if (dollarIdx !== -1 && offset >= label.start + dollarIdx) {
                return makeFacetId(slot.id, 'routing');
            }
            return makeFacetId(slot.id, 'state');
        }
    }

    const facets = extractSlotFacets(slot);
    let best: SlotFacet | null = null;
    for (const f of facets) {
        if (offset >= f.span.start && offset <= f.span.end) {
            if (
                !best ||
                f.span.end - f.span.start < best.span.end - best.span.start
            ) {
                best = f;
            }
        }
    }
    if (best) {
        return best.facetId;
    }
    return isTrackStatement(slot.node) ? makeFacetId(slot.id, 'body') : slot.id;
}

// ── Structural AST diff + recursive surgical splice ─────────────────────────

interface DiffContext {
    readonly slotId: string;
    readonly committedSource: string;
    readonly liveSource: string;
    readonly liveOffset: number;
    readonly facets: DirtySlotFacet[];
    structural: boolean;
}

function shiftSpan(span: SourceSpan, offset: number): SourceSpan {
    return { end: span.end + offset, start: span.start + offset };
}

interface TextReplace {
    start: number;
    end: number;
    text: string;
}

function applyReplacements(
    source: string,
    baseStart: number,
    baseEnd: number,
    replacements: readonly TextReplace[],
): string {
    if (replacements.length === 0) {
        return source.slice(baseStart, baseEnd);
    }
    const sorted = [...replacements].sort((a, b) => b.start - a.start);
    let out = source.slice(baseStart, baseEnd);
    for (const rep of sorted) {
        const relStart = rep.start - baseStart;
        const relEnd = rep.end - baseStart;
        out = out.slice(0, relStart) + rep.text + out.slice(relEnd);
    }
    return out;
}

function diffAndSpliceObject(
    cObj: ObjectExpression & { properties: Property[] },
    lObj: ObjectExpression & { properties: Property[] },
    prefix: string,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
): string {
    const cByKey = new Map<string, Property>();
    for (const p of cObj.properties) {
        const k = propertyKeyName(p);
        if (k) {
            cByKey.set(k, p);
        }
    }
    const lByKey = new Map<string, Property>();
    for (const p of lObj.properties) {
        const k = propertyKeyName(p);
        if (k) {
            lByKey.set(k, p);
        }
    }

    const addedSelected: Property[] = [];
    const removedSelected = new Set<string>();
    const modifiedReplacements = new Map<string, TextReplace>();

    // Modified and added properties
    for (const lProp of lObj.properties) {
        const key = propertyKeyName(lProp);
        if (!key) {
            continue;
        }
        const facetKey = prefix ? `${prefix}.${key}` : key;
        const facetId = makeFacetId(ctx.slotId, facetKey);
        const cProp = cByKey.get(key);
        if (!cProp) {
            ctx.facets.push({
                facetId,
                facetKey,
                kind: 'added',
                label: key,
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: lProp.end, start: lProp.start },
                    ctx.liveOffset,
                ),
            });
            if (selected && isFacetSelected(selected, facetId)) {
                applied.add(facetId);
                addedSelected.push(lProp);
            }
            continue;
        }
        if (canonicalEqual(cProp.value, lProp.value)) {
            continue;
        }
        const cVal = unwrapAssertions(cProp.value);
        const lVal = unwrapAssertions(lProp.value);
        if (
            (isSimpleObject(cVal) && isSimpleObject(lVal)) ||
            (isSimpleArray(cVal) && isSimpleArray(lVal)) ||
            (cVal.type === 'CallExpression' &&
                lVal.type === 'CallExpression') ||
            (cVal.type === 'MemberExpression' &&
                lVal.type === 'MemberExpression')
        ) {
            const nextText = diffAndSpliceExpr(
                cVal,
                lVal,
                cVal.type === 'CallExpression' ||
                    cVal.type === 'MemberExpression'
                    ? `${facetKey}/`
                    : facetKey,
                key,
                ctx,
                selected,
                applied,
            );
            if (
                selected &&
                nextText !== ctx.committedSource.slice(cVal.start, cVal.end)
            ) {
                modifiedReplacements.set(key, {
                    end: cVal.end,
                    start: cVal.start,
                    text: nextText,
                });
            }
        } else {
            ctx.facets.push({
                facetId,
                facetKey,
                kind: 'modified',
                label: key,
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: lProp.value.end, start: lProp.value.start },
                    ctx.liveOffset,
                ),
            });
            if (selected && isFacetSelected(selected, facetId)) {
                applied.add(facetId);
                if (cProp.shorthand) {
                    modifiedReplacements.set(key, {
                        end: cProp.end,
                        start: cProp.start,
                        text: ctx.liveSource.slice(lProp.start, lProp.end),
                    });
                } else {
                    modifiedReplacements.set(key, {
                        end: cProp.value.end,
                        start: cProp.value.start,
                        text: ctx.liveSource.slice(
                            lProp.value.start,
                            lProp.value.end,
                        ),
                    });
                }
            }
        }
    }

    // Removed properties
    for (const cProp of cObj.properties) {
        const key = propertyKeyName(cProp);
        if (!key || lByKey.has(key)) {
            continue;
        }
        const facetKey = prefix ? `${prefix}.${key}` : key;
        const facetId = makeFacetId(ctx.slotId, facetKey);
        ctx.facets.push({
            facetId,
            facetKey,
            kind: 'removed',
            label: key,
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: lObj.end, start: lObj.start },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            removedSelected.add(key);
        }
    }

    if (!selected) {
        return '';
    }
    if (addedSelected.length === 0 && removedSelected.size === 0) {
        return applyReplacements(ctx.committedSource, cObj.start, cObj.end, [
            ...modifiedReplacements.values(),
        ]);
    }

    // Reconstruct object literal cleanly preserving every untouched property slice.
    const keptProps: string[] = [];
    for (const cProp of cObj.properties) {
        const key = propertyKeyName(cProp);
        if (key && removedSelected.has(key)) {
            continue;
        }
        const rep = key ? modifiedReplacements.get(key) : undefined;
        if (rep) {
            keptProps.push(
                applyReplacements(ctx.committedSource, cProp.start, cProp.end, [
                    rep,
                ]),
            );
        } else {
            keptProps.push(ctx.committedSource.slice(cProp.start, cProp.end));
        }
    }
    for (const added of addedSelected) {
        keptProps.push(ctx.liveSource.slice(added.start, added.end));
    }
    return keptProps.length === 0 ? '{}' : `{ ${keptProps.join(', ')} }`;
}

function diffAndSpliceArray(
    cArr: ShorelineNode & {
        type: 'ArrayExpression';
        elements: (ShorelineNode | null)[];
    },
    lArr: ShorelineNode & {
        type: 'ArrayExpression';
        elements: (ShorelineNode | null)[];
    },
    pathKey: string,
    displayLabel: string,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
): string {
    const cleanKey = pathKey.endsWith('/') ? pathKey.slice(0, -1) : pathKey;
    if (cArr.elements.length !== lArr.elements.length) {
        const facetId = makeFacetId(ctx.slotId, cleanKey);
        ctx.facets.push({
            facetId,
            facetKey: cleanKey,
            kind: 'modified',
            label: displayLabel,
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: lArr.end, start: lArr.start },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            return ctx.liveSource.slice(lArr.start, lArr.end);
        }
        return selected ? ctx.committedSource.slice(cArr.start, cArr.end) : '';
    }

    const replacements: TextReplace[] = [];
    for (let i = 0; i < cArr.elements.length; i++) {
        const cEl = cArr.elements[i];
        const lEl = lArr.elements[i];
        if (!cEl || !lEl || canonicalEqual(cEl, lEl)) {
            continue;
        }
        const itemKey = cleanKey ? `${cleanKey}.${i}` : String(i);
        const nextText = diffAndSpliceExpr(
            cEl,
            lEl,
            itemKey,
            formatFacetLabel(itemKey),
            ctx,
            selected,
            applied,
        );
        if (
            selected &&
            nextText !== ctx.committedSource.slice(cEl.start, cEl.end)
        ) {
            replacements.push({
                end: cEl.end,
                start: cEl.start,
                text: nextText,
            });
        }
    }
    if (!selected) {
        return '';
    }
    return applyReplacements(
        ctx.committedSource,
        cArr.start,
        cArr.end,
        replacements,
    );
}

function diffAndSpliceCallArgs(
    cStep: Extract<ChainStep, { kind: 'call' | 'method' }>,
    lStep: Extract<ChainStep, { kind: 'call' | 'method' }>,
    stepKey: string,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
    callReplacements: TextReplace[],
): void {
    const cArgs = cStep.node.arguments;
    const lArgs = lStep.node.arguments;

    if (hasSpreadArg(cArgs) || hasSpreadArg(lArgs)) {
        if (canonicalEqual(cStep.node, lStep.node)) {
            return;
        }
        const facetId = makeFacetId(ctx.slotId, stepKey);
        ctx.facets.push({
            facetId,
            facetKey: stepKey,
            kind: 'modified',
            label: cStep.name,
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: lStep.node.end, start: lStep.node.start },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            const cOpen = ctx.committedSource.indexOf(
                '(',
                cStep.node.callee.end,
            );
            const lOpen = ctx.liveSource.indexOf('(', lStep.node.callee.end);
            if (cOpen !== -1 && lOpen !== -1) {
                callReplacements.push({
                    end: cStep.node.end,
                    start: cOpen,
                    text: ctx.liveSource.slice(lOpen, lStep.node.end),
                });
            }
        }
        return;
    }

    const singleObjArg =
        cArgs.filter((a) => isSimpleObject(unwrapAssertions(a))).length === 1 &&
        lArgs.filter((a) => isSimpleObject(unwrapAssertions(a))).length === 1;

    const minLen = Math.min(cArgs.length, lArgs.length);
    const argMods = new Map<number, TextReplace>();

    for (let i = 0; i < minLen; i++) {
        const cArg = cArgs[i];
        const lArg = lArgs[i];
        if (canonicalEqual(cArg, lArg)) {
            continue;
        }
        const cUn = unwrapAssertions(cArg);
        const lUn = unwrapAssertions(lArg);
        if (isSimpleObject(cUn) && isSimpleObject(lUn)) {
            const objPrefix = singleObjArg ? stepKey : `${stepKey}.${i}`;
            const nextText = diffAndSpliceObject(
                cUn,
                lUn,
                objPrefix,
                ctx,
                selected,
                applied,
            );
            if (
                selected &&
                nextText !== ctx.committedSource.slice(cUn.start, cUn.end)
            ) {
                argMods.set(i, {
                    end: cUn.end,
                    start: cUn.start,
                    text: nextText,
                });
            }
            continue;
        }
        const argKey = `${stepKey}.${i}`;
        const label = labelForArgNode(lStep.name, lArgs, i, lArg, argKey);
        const nextText = diffAndSpliceExpr(
            cArg,
            lArg,
            cUn.type === 'CallExpression' || cUn.type === 'MemberExpression'
                ? `${argKey}/`
                : argKey,
            label,
            ctx,
            selected,
            applied,
        );
        if (
            selected &&
            nextText !== ctx.committedSource.slice(cArg.start, cArg.end)
        ) {
            argMods.set(i, {
                end: cArg.end,
                start: cArg.start,
                text: nextText,
            });
        }
    }

    const addedSelectedArgs: ShorelineNode[] = [];
    for (let i = minLen; i < lArgs.length; i++) {
        const lArg = lArgs[i];
        const argKey = `${stepKey}.${i}`;
        const facetId = makeFacetId(ctx.slotId, argKey);
        ctx.facets.push({
            facetId,
            facetKey: argKey,
            kind: 'added',
            label: labelForArgNode(lStep.name, lArgs, i, lArg, argKey),
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: lArg.end, start: lArg.start },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            addedSelectedArgs.push(lArg);
        }
    }

    const removedSelectedIdx = new Set<number>();
    for (let i = minLen; i < cArgs.length; i++) {
        const argKey = `${stepKey}.${i}`;
        const facetId = makeFacetId(ctx.slotId, argKey);
        const anchorStart = Math.max(lStep.node.start, lStep.node.end - 1);
        ctx.facets.push({
            facetId,
            facetKey: argKey,
            kind: 'removed',
            label: formatFacetLabel(argKey),
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: lStep.node.end, start: anchorStart },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            removedSelectedIdx.add(i);
        }
    }

    if (!selected) {
        return;
    }

    if (addedSelectedArgs.length === 0 && removedSelectedIdx.size === 0) {
        for (const rep of argMods.values()) {
            callReplacements.push(rep);
        }
        return;
    }

    const cOpen = ctx.committedSource.indexOf('(', cStep.node.callee.end);
    if (cOpen === -1) {
        return;
    }
    const nextArgs: string[] = [];
    for (let i = 0; i < cArgs.length; i++) {
        if (removedSelectedIdx.has(i)) {
            continue;
        }
        const rep = argMods.get(i);
        if (rep) {
            nextArgs.push(
                applyReplacements(
                    ctx.committedSource,
                    cArgs[i].start,
                    cArgs[i].end,
                    [rep],
                ),
            );
        } else {
            nextArgs.push(
                ctx.committedSource.slice(cArgs[i].start, cArgs[i].end),
            );
        }
    }
    for (const added of addedSelectedArgs) {
        nextArgs.push(ctx.liveSource.slice(added.start, added.end));
    }
    callReplacements.push({
        end: cStep.node.end,
        start: cOpen,
        text: `(${nextArgs.join(', ')})`,
    });
}

function diffAndSpliceExpr(
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    prefix: string,
    fallbackLabel: string,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
): string {
    if (canonicalEqual(cNode, lNode)) {
        return selected
            ? ctx.committedSource.slice(cNode.start, cNode.end)
            : '';
    }

    const cUn = unwrapAssertions(cNode);
    const lUn = unwrapAssertions(lNode);
    const cleanPrefix = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;

    if (isSimpleObject(cUn) && isSimpleObject(lUn)) {
        const res = diffAndSpliceObject(
            cUn,
            lUn,
            cleanPrefix,
            ctx,
            selected,
            applied,
        );
        return selected
            ? applyReplacements(ctx.committedSource, cNode.start, cNode.end, [
                  { end: cUn.end, start: cUn.start, text: res },
              ])
            : '';
    }

    if (isSimpleArray(cUn) && isSimpleArray(lUn)) {
        const res = diffAndSpliceArray(
            cUn,
            lUn,
            cleanPrefix,
            fallbackLabel,
            ctx,
            selected,
            applied,
        );
        return selected
            ? applyReplacements(ctx.committedSource, cNode.start, cNode.end, [
                  { end: cUn.end, start: cUn.start, text: res },
              ])
            : '';
    }

    // Attempt fluent chain alignment (including optional trailing `.track()` / `.scope()` wrapper).
    const cSteps = unwindChain(cUn);
    const lSteps = unwindChain(lUn);

    // Handle a trailing `.track(...)` / `.scope(...)` added or removed at the tail of an otherwise-aligned chain.
    const cLast = cSteps[cSteps.length - 1];
    const lLast = lSteps[lSteps.length - 1];
    const addedTail =
        lSteps.length === cSteps.length + 1 &&
        isTrailingWrapperMethod(lLast) &&
        chainsAlign(cSteps, lSteps.slice(0, -1))
            ? (lLast as Extract<ChainStep, { kind: 'method' }>)
            : null;
    const removedTail =
        cSteps.length === lSteps.length + 1 &&
        isTrailingWrapperMethod(cLast) &&
        chainsAlign(cSteps.slice(0, -1), lSteps)
            ? (cLast as Extract<ChainStep, { kind: 'method' }>)
            : null;

    const alignedCSteps = removedTail ? cSteps.slice(0, -1) : cSteps;
    const alignedLSteps = addedTail ? lSteps.slice(0, -1) : lSteps;

    const isMultiOrCallChain =
        alignedCSteps.length > 1 ||
        alignedCSteps[0]?.kind === 'call' ||
        alignedCSteps[0]?.kind === 'method';

    if (isMultiOrCallChain && chainsAlign(alignedCSteps, alignedLSteps)) {
        const joinStep = (key: string): string => {
            if (!prefix) {
                return key;
            }
            return prefix.endsWith('/')
                ? `${prefix}${key}`
                : `${prefix}/${key}`;
        };
        const replacements: TextReplace[] = [];
        for (let i = 0; i < alignedCSteps.length; i++) {
            const cStep = alignedCSteps[i];
            const lStep = alignedLSteps[i];
            if (
                (cStep.kind === 'call' || cStep.kind === 'method') &&
                (lStep.kind === 'call' || lStep.kind === 'method')
            ) {
                diffAndSpliceCallArgs(
                    cStep,
                    lStep,
                    joinStep(cStep.key),
                    ctx,
                    selected,
                    applied,
                    replacements,
                );
            } else if (
                cStep.kind === 'base' &&
                lStep.kind === 'base' &&
                !canonicalEqual(cStep.node, lStep.node)
            ) {
                const baseKey = joinStep(
                    cStep.name === 'pattern' ? 'pattern' : 'base',
                );
                const facetId = makeFacetId(ctx.slotId, baseKey);
                ctx.facets.push({
                    facetId,
                    facetKey: baseKey,
                    kind: 'modified',
                    label: cStep.name === 'pattern' ? 'pattern' : 'base',
                    slotId: ctx.slotId,
                    span: shiftSpan(
                        { end: lStep.node.end, start: lStep.node.start },
                        ctx.liveOffset,
                    ),
                });
                if (selected && isFacetSelected(selected, facetId)) {
                    applied.add(facetId);
                    replacements.push({
                        end: cStep.node.end,
                        start: cStep.node.start,
                        text: ctx.liveSource.slice(
                            lStep.node.start,
                            lStep.node.end,
                        ),
                    });
                }
            }
        }

        let appendTailText = '';
        let removeTailSpan: SourceSpan | null = null;
        if (addedTail) {
            const tailKey = joinStep(addedTail.key);
            const facetId = makeFacetId(ctx.slotId, tailKey);
            ctx.facets.push({
                facetId,
                facetKey: tailKey,
                kind: 'added',
                label: addedTail.name,
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: addedTail.node.end, start: addedTail.dotStart },
                    ctx.liveOffset,
                ),
            });
            if (selected && isFacetSelected(selected, facetId)) {
                applied.add(facetId);
                appendTailText = ctx.liveSource.slice(
                    addedTail.dotStart,
                    addedTail.node.end,
                );
            }
        } else if (removedTail) {
            const tailKey = joinStep(removedTail.key);
            const facetId = makeFacetId(ctx.slotId, tailKey);
            const anchorStart = Math.max(lUn.start, lUn.end - 1);
            ctx.facets.push({
                facetId,
                facetKey: tailKey,
                kind: 'removed',
                label: removedTail.name,
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: lUn.end, start: anchorStart },
                    ctx.liveOffset,
                ),
            });
            if (selected && isFacetSelected(selected, facetId)) {
                applied.add(facetId);
                removeTailSpan = {
                    end: removedTail.node.end,
                    start: removedTail.dotStart,
                };
            }
        }

        if (!selected) {
            return '';
        }
        if (removeTailSpan) {
            replacements.push({
                end: removeTailSpan.end,
                start: removeTailSpan.start,
                text: '',
            });
        }
        const spliced =
            applyReplacements(
                ctx.committedSource,
                cNode.start,
                cNode.end,
                replacements,
            ) + appendTailText;
        return spliced;
    }

    // Structural fallback at this expression level (or leaf value replacement).
    const isTopLevelBody = !cleanPrefix;
    const facetKey = isTopLevelBody ? 'body' : cleanPrefix;
    const facetId = isTopLevelBody
        ? makeFacetId(ctx.slotId, 'body')
        : makeFacetId(ctx.slotId, facetKey);
    if (isTopLevelBody) {
        ctx.structural = true;
    }
    const isPattern =
        lUn.type === 'TaggedTemplateExpression' && isPatternTag(lUn);
    ctx.facets.push({
        facetId,
        facetKey,
        kind: isTopLevelBody ? 'structural' : 'modified',
        label: isPattern ? 'pattern' : fallbackLabel,
        slotId: ctx.slotId,
        span: shiftSpan({ end: lNode.end, start: lNode.start }, ctx.liveOffset),
    });
    if (selected && isFacetSelected(selected, facetId)) {
        applied.add(facetId);
        return ctx.liveSource.slice(lNode.start, lNode.end);
    }
    return selected ? ctx.committedSource.slice(cNode.start, cNode.end) : '';
}

function isFacetSelected(
    selected: ReadonlySet<string>,
    facetId: string,
): boolean {
    for (const claimId of selected) {
        if (facetCovers(claimId, facetId)) {
            return true;
        }
    }
    return false;
}

function parseSingleStatement(source: string): Statement | null {
    const parsed = parseShoreline(source, { cache: false, recover: false });
    if (
        parsed.diagnostics.length > 0 ||
        parsed.broken.length > 0 ||
        parsed.program.body.length !== 1
    ) {
        return null;
    }
    return parsed.program.body[0];
}

function diffAndSpliceTrack(
    cTrack: TrackStatement,
    lTrack: TrackStatement,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
): string {
    const [cPrefixLen, cState] = splitTrackPrefix(cTrack.label.raw);
    const [lPrefixLen, lState] = splitTrackPrefix(lTrack.label.raw);
    const cParts = labelParts(cTrack.label.raw);
    const lParts = labelParts(lTrack.label.raw);

    let nextState = cState;
    let nextSuffix = cParts.suffix;
    let labelChanged = false;

    if (cState.mute !== lState.mute || cState.solo !== lState.solo) {
        const facetId = makeFacetId(ctx.slotId, 'state');
        const stateEnd = lTrack.label.start + lPrefixLen + lParts.name.length;
        ctx.facets.push({
            facetId,
            facetKey: 'state',
            kind: 'modified',
            label: lState.solo ? 'solo' : lState.mute ? 'mute' : 'mute/solo',
            slotId: ctx.slotId,
            span: shiftSpan(
                { end: stateEnd, start: lTrack.label.start },
                ctx.liveOffset,
            ),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            nextState = lState;
            labelChanged = true;
        }
    }

    if (cParts.suffix !== lParts.suffix) {
        const facetId = makeFacetId(ctx.slotId, 'routing');
        const dollarIdx = lTrack.label.raw.indexOf('$', lPrefixLen);
        const span: SourceSpan =
            dollarIdx !== -1
                ? {
                      end: lTrack.label.end,
                      start: lTrack.label.start + dollarIdx,
                  }
                : { end: lTrack.label.end, start: lTrack.label.start };
        ctx.facets.push({
            facetId,
            facetKey: 'routing',
            kind:
                lParts.suffix === null
                    ? 'removed'
                    : cParts.suffix === null
                      ? 'added'
                      : 'modified',
            label: 'routing',
            slotId: ctx.slotId,
            span: shiftSpan(span, ctx.liveOffset),
        });
        if (selected && isFacetSelected(selected, facetId)) {
            applied.add(facetId);
            nextSuffix = lParts.suffix;
            labelChanged = true;
        }
    }

    const nextBody = diffAndSpliceExpr(
        cTrack.body,
        lTrack.body,
        '',
        'body',
        ctx,
        selected,
        applied,
    );

    if (!selected) {
        return '';
    }

    const replacements: TextReplace[] = [];
    if (labelChanged) {
        const baseName = cTrack.label.raw.slice(
            cPrefixLen,
            cParts.suffix !== null
                ? cTrack.label.raw.indexOf('$', cPrefixLen)
                : cTrack.label.raw.length,
        );
        const withSuffix =
            nextSuffix !== null ? `${baseName}$${nextSuffix}` : baseName;
        const nextLabel = withTrackState(withSuffix, nextState);
        replacements.push({
            end: cTrack.label.end,
            start: cTrack.label.start,
            text: nextLabel,
        });
    }
    if (
        nextBody !==
        ctx.committedSource.slice(cTrack.body.start, cTrack.body.end)
    ) {
        replacements.push({
            end: cTrack.body.end,
            start: cTrack.body.start,
            text: nextBody,
        });
    }
    return applyReplacements(
        ctx.committedSource,
        0,
        ctx.committedSource.length,
        replacements,
    );
}

/**
 * Computes the granular semantic diff between a slot's committed running
 * source and its live editor source.
 */
export function diffSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveSlotOffset = 0,
): SlotFacetDiff {
    if (committedSource === liveSource) {
        return { facets: [], structural: false };
    }
    const cStmt = parseSingleStatement(committedSource);
    const lStmt = parseSingleStatement(liveSource);
    if (!cStmt || !lStmt || cStmt.type !== lStmt.type) {
        return {
            facets: [
                {
                    facetId: slotId,
                    facetKey: null,
                    kind: 'structural',
                    label: 'slot',
                    slotId,
                    span: shiftSpan(
                        { end: liveSource.length, start: 0 },
                        liveSlotOffset,
                    ),
                },
            ],
            structural: true,
        };
    }

    const ctx: DiffContext = {
        committedSource,
        facets: [],
        liveOffset: liveSlotOffset,
        liveSource,
        slotId,
        structural: false,
    };
    const applied = new Set<string>();

    if (isTrackStatement(cStmt) && isTrackStatement(lStmt)) {
        diffAndSpliceTrack(cStmt, lStmt, ctx, null, applied);
        return { facets: ctx.facets, structural: ctx.structural };
    }

    const cExpr = statementRootExpression(cStmt);
    const lExpr = statementRootExpression(lStmt);
    if (!cExpr || !lExpr) {
        if (canonicalEqual(cStmt, lStmt)) {
            return { facets: [], structural: false };
        }
        return {
            facets: [
                {
                    facetId: slotId,
                    facetKey: null,
                    kind: 'structural',
                    label: 'slot',
                    slotId,
                    span: shiftSpan(
                        { end: liveSource.length, start: 0 },
                        liveSlotOffset,
                    ),
                },
            ],
            structural: true,
        };
    }

    diffAndSpliceExpr(cExpr, lExpr, '', 'value', ctx, null, applied);
    return { facets: ctx.facets, structural: ctx.structural };
}

/**
 * Overlays ONLY the dirty semantic facets covered by `allowedClaimIds` from
 * `liveSource` onto `committedSource`, leaving every other dirty facet untouched.
 */
export function spliceSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    allowedClaimIds: ReadonlySet<string>,
): SplicedSlotResult {
    if (committedSource === liveSource) {
        return {
            appliedFacetIds: [],
            changed: false,
            fullyApplied: true,
            remainingFacetIds: [],
            sourceText: committedSource,
        };
    }

    // Whole-slot ownership applies `liveSource` directly.
    if (allowedClaimIds.has(slotId)) {
        const diff = diffSlotFacets(committedSource, liveSource, slotId);
        return {
            appliedFacetIds: [slotId, ...diff.facets.map((f) => f.facetId)],
            changed: true,
            fullyApplied: true,
            remainingFacetIds: [],
            sourceText: liveSource,
        };
    }

    const cStmt = parseSingleStatement(committedSource);
    const lStmt = parseSingleStatement(liveSource);
    if (!cStmt || !lStmt || cStmt.type !== lStmt.type) {
        return {
            appliedFacetIds: [],
            changed: false,
            fullyApplied: false,
            remainingFacetIds: [slotId],
            sourceText: committedSource,
        };
    }

    const ctx: DiffContext = {
        committedSource,
        facets: [],
        liveOffset: 0,
        liveSource,
        slotId,
        structural: false,
    };
    const applied = new Set<string>();
    let synthesized: string;

    if (isTrackStatement(cStmt) && isTrackStatement(lStmt)) {
        synthesized = diffAndSpliceTrack(
            cStmt,
            lStmt,
            ctx,
            allowedClaimIds,
            applied,
        );
    } else {
        const cExpr = statementRootExpression(cStmt);
        const lExpr = statementRootExpression(lStmt);
        if (!cExpr || !lExpr) {
            return {
                appliedFacetIds: [],
                changed: false,
                fullyApplied: false,
                remainingFacetIds: [slotId],
                sourceText: committedSource,
            };
        }
        const nextExpr = diffAndSpliceExpr(
            cExpr,
            lExpr,
            '',
            'value',
            ctx,
            allowedClaimIds,
            applied,
        );
        synthesized =
            nextExpr === committedSource.slice(cExpr.start, cExpr.end)
                ? committedSource
                : applyReplacements(
                      committedSource,
                      0,
                      committedSource.length,
                      [{ end: cExpr.end, start: cExpr.start, text: nextExpr }],
                  );
    }

    const remainingFacetIds = ctx.facets
        .filter((f) => !applied.has(f.facetId))
        .map((f) => f.facetId);

    if (applied.size === 0 || synthesized === committedSource) {
        return {
            appliedFacetIds: [],
            changed: false,
            fullyApplied: remainingFacetIds.length === 0,
            remainingFacetIds,
            sourceText: committedSource,
        };
    }

    // Safety check: verify synthesized slot parses strictly with zero errors.
    if (!parseSingleStatement(synthesized)) {
        return {
            appliedFacetIds: [],
            changed: false,
            fullyApplied: false,
            remainingFacetIds: ctx.facets.map((f) => f.facetId),
            sourceText: committedSource,
        };
    }

    const fullyApplied = remainingFacetIds.length === 0;
    return {
        appliedFacetIds: [...applied],
        changed: true,
        fullyApplied,
        remainingFacetIds,
        sourceText: fullyApplied ? liveSource : synthesized,
    };
}
