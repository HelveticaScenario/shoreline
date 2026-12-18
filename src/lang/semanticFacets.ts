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
import { applyEdits } from './textEdit';
import { openNode } from './nodeBase';
import { dotMember, unwrapAssertions } from './nodeQueries';
import { parseShoreline } from './parser';
import { canonical } from './sameProgram';
import type { PatchSlotNode } from './slotTree';
import { labelParts, splitTrackPrefix, withTrackState } from './trackLabels';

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
        return (
            t.facetKey !== 'state' &&
            t.facetKey !== 'routing' &&
            t.facetKey !== 'delete'
        );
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
    if (facetKey === 'delete') {
        return 'delete';
    }
    if (facetKey === 'base') {
        return 'source';
    }
    if (facetKey === 'tap') {
        return 'output';
    }
    if (facetKey.startsWith('order.')) {
        return `move .${facetKey.slice('order.'.length)}`;
    }
    const slashParts = facetKey.split('/');
    const tail = slashParts[slashParts.length - 1] ?? facetKey;
    if (tail.startsWith('order.')) {
        return `move .${tail.slice('order.'.length)}`;
    }
    if (tail === 'op' || tail.endsWith('.op')) {
        return 'mix/op';
    }
    const dotParts = tail.split('.');
    const last = dotParts[dotParts.length - 1] ?? tail;
    if (/^\d+$/.test(last) && dotParts.length >= 2) {
        return dotParts.slice(-2).join('.');
    }
    return last;
}

// ── Canonical AST equality (whitespace/comment/quote invariant) ─────────────

function canonicalFingerprint(node: ShorelineNode): string | null {
    try {
        return JSON.stringify(canonical(openNode(node)));
    } catch {
        return null;
    }
}

function canonicalEqual(a: ShorelineNode, b: ShorelineNode): boolean {
    const fa = canonicalFingerprint(a);
    return fa !== null && fa === canonicalFingerprint(b);
}

/**
 * Returns true if the first non-whitespace token starting at `offset` is `.`
 * (or `?.`), and false when a closing `)` precedes the dot (parenthesized receiver).
 */
function hasDirectDotAt(
    source: string,
    offset: number,
    limit: number,
): boolean {
    let i = offset;
    while (i < limit) {
        const ch = source[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i += 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            i = nl === -1 ? limit : nl + 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? limit : close + 2;
            continue;
        }
        return ch === '.' || (ch === '?' && source[i + 1] === '.');
    }
    return false;
}

/** Returns true if the first non-whitespace token at `offset` is `)` (parenthesized operand). */
function startsWithClosingParen(
    source: string,
    offset: number,
    limit: number,
): boolean {
    let i = offset;
    while (i < limit) {
        const ch = source[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i += 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            i = nl === -1 ? limit : nl + 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? limit : close + 2;
            continue;
        }
        return ch === ')';
    }
    return false;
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
          dotStart: number;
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
                dotStart: member.object.end,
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
        if (
            prop.type !== 'Property' ||
            prop.computed ||
            prop.method ||
            prop.kind !== 'init'
        ) {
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

type TailStep = Extract<ChainStep, { kind: 'method' | 'member' }>;

function isTailStep(step: ChainStep): step is TailStep {
    return step.kind === 'method' || step.kind === 'member';
}

function trimmedDotStart(
    source: string,
    dotStart: number,
    nodeEnd: number,
): number {
    let i = dotStart;
    while (i < nodeEnd && /\s/.test(source[i] ?? '')) {
        i += 1;
    }
    return i;
}

function methodHeaderEnd(source: string, step: TailStep): number {
    if (step.kind === 'member') {
        return step.node.end;
    }
    const openParen = source.indexOf('(', step.dotStart);
    if (openParen !== -1 && openParen < step.node.end) {
        return openParen;
    }
    return step.node.end;
}

function tailStepsEqualOwn(cStep: TailStep, lStep: TailStep): boolean {
    if (cStep.kind !== lStep.kind || cStep.name !== lStep.name) {
        return false;
    }
    if (cStep.kind === 'member') {
        return true;
    }
    const cArgs = cStep.node.arguments;
    const lArgs = (lStep as Extract<ChainStep, { kind: 'method' }>).node
        .arguments;
    if (cArgs.length !== lArgs.length) {
        return false;
    }
    for (let i = 0; i < cArgs.length; i++) {
        if (!canonicalEqual(cArgs[i], lArgs[i])) {
            return false;
        }
    }
    return true;
}

/** Longest Increasing Subsequence indices (into `values`) for order-change detection. */
function computeLisIndices(values: readonly number[]): Set<number> {
    const n = values.length;
    if (n === 0) {
        return new Set();
    }
    const dp = new Array<number>(n).fill(1);
    const prev = new Array<number>(n).fill(-1);
    let bestEnd = 0;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < i; j++) {
            if (values[j] < values[i] && dp[j] + 1 > dp[i]) {
                dp[i] = dp[j] + 1;
                prev[i] = j;
            }
        }
        if (dp[i] > dp[bestEnd]) {
            bestEnd = i;
        }
    }
    const kept = new Set<number>();
    let cur = bestEnd;
    while (cur !== -1) {
        kept.add(cur);
        cur = prev[cur];
    }
    return kept;
}

/** Canonical LCS matching of array elements, returning matched `(ci, li)` pairs in ascending order. */
function computeCanonicalArrayLcs(
    cEls: readonly ShorelineNode[],
    lEls: readonly ShorelineNode[],
): Array<{ ci: number; li: number }> {
    const m = cEls.length;
    const n = lEls.length;
    const cKeys = cEls.map(canonicalFingerprint);
    const lKeys = lEls.map(canonicalFingerprint);
    const eq = (i: number, j: number): boolean =>
        cKeys[i] !== null && cKeys[i] === lKeys[j];
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
        new Array<number>(n + 1).fill(0),
    );
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            if (eq(i, j)) {
                dp[i][j] = dp[i + 1][j + 1] + 1;
            } else {
                dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
    }
    const pairs: Array<{ ci: number; li: number }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        if (eq(i, j)) {
            pairs.push({ ci: i, li: j });
            i += 1;
            j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            i += 1;
        } else {
            j += 1;
        }
    }
    return pairs;
}

function headsAlign(c0: ChainStep, l0: ChainStep): boolean {
    if (c0.kind !== l0.kind || c0.name !== l0.name) {
        return false;
    }
    if (c0.kind === 'base' && c0.node.type !== l0.node.type) {
        return false;
    }
    return true;
}

/**
 * Pairs chain tail steps (`method` / `member`) by `(kind, name)`.
 * When duplicate module names exist (e.g. two `.lpf()`), uses monotonic DP
 * maximizing exact argument matches while breaking ties by normalized position
 * distance so editing one duplicate never inverts pairing with the other.
 */
function pairChainTails(
    cTail: readonly TailStep[],
    lTail: readonly TailStep[],
): Array<{ ci: number; li: number }> {
    const cGroups = new Map<string, number[]>();
    const lGroups = new Map<string, number[]>();
    for (let ci = 0; ci < cTail.length; ci++) {
        const gKey = `${cTail[ci].kind}:${cTail[ci].name}`;
        let arr = cGroups.get(gKey);
        if (!arr) {
            arr = [];
            cGroups.set(gKey, arr);
        }
        arr.push(ci);
    }
    for (let li = 0; li < lTail.length; li++) {
        const gKey = `${lTail[li].kind}:${lTail[li].name}`;
        let arr = lGroups.get(gKey);
        if (!arr) {
            arr = [];
            lGroups.set(gKey, arr);
        }
        arr.push(li);
    }

    const cScale = Math.max(1, cTail.length - 1);
    const lScale = Math.max(1, lTail.length - 1);
    const pairs: Array<{ ci: number; li: number }> = [];
    for (const [gKey, cIdxs] of cGroups) {
        const lIdxs = lGroups.get(gKey);
        if (!lIdxs || lIdxs.length === 0) {
            continue;
        }
        if (cIdxs.length === 1 && lIdxs.length === 1) {
            pairs.push({ ci: cIdxs[0], li: lIdxs[0] });
            continue;
        }
        const m = cIdxs.length;
        const n = lIdxs.length;
        const count = Math.min(m, n);
        // Monotonic DP pairing exactly `count` elements from cIdxs and lIdxs,
        // maximizing (exactMatches * 1000 - normalizedPositionDistance).
        const NEG = -1e12;
        const dp: number[][][] = Array.from({ length: m + 1 }, () =>
            Array.from({ length: n + 1 }, () =>
                new Array<number>(count + 1).fill(NEG),
            ),
        );
        const choice: number[][][] = Array.from({ length: m + 1 }, () =>
            Array.from({ length: n + 1 }, () =>
                new Array<number>(count + 1).fill(0),
            ),
        );
        for (let i = 0; i <= m; i++) {
            for (let j = 0; j <= n; j++) {
                dp[i][j][0] = 0;
            }
        }
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                const maxK = Math.min(count, m - i, n - j);
                for (let k = 1; k <= maxK; k++) {
                    let best = NEG;
                    let bestChoice = 0;
                    // Pair (i, j)
                    const pairBase = dp[i + 1][j + 1][k - 1];
                    if (pairBase > NEG / 2) {
                        const ci = cIdxs[i];
                        const li = lIdxs[j];
                        const exact = tailStepsEqualOwn(cTail[ci], lTail[li])
                            ? 1000
                            : 0;
                        const dist = Math.abs(ci / cScale - li / lScale);
                        const score = pairBase + exact - dist;
                        if (score > best) {
                            best = score;
                            bestChoice = 1;
                        }
                    }
                    // Skip cIdxs[i]
                    if (dp[i + 1][j][k] > best) {
                        best = dp[i + 1][j][k];
                        bestChoice = 2;
                    }
                    // Skip lIdxs[j]
                    if (dp[i][j + 1][k] > best) {
                        best = dp[i][j + 1][k];
                        bestChoice = 3;
                    }
                    dp[i][j][k] = best;
                    choice[i][j][k] = bestChoice;
                }
            }
        }
        let i = 0;
        let j = 0;
        let k = count;
        while (k > 0 && i < m && j < n) {
            const c = choice[i][j][k];
            if (c === 1) {
                pairs.push({ ci: cIdxs[i], li: lIdxs[j] });
                i += 1;
                j += 1;
                k -= 1;
            } else if (c === 2) {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.sort((a, b) => a.li - b.li);
    return pairs;
}

function isBinaryExpression(node: ShorelineNode): node is ShorelineNode & {
    type: 'BinaryExpression';
    operator: string;
    left: ShorelineNode;
    right: ShorelineNode;
} {
    return node.type === 'BinaryExpression';
}

function exprsShareStructure(a: ShorelineNode, b: ShorelineNode): boolean {
    if (canonicalEqual(a, b)) {
        return true;
    }
    const aUn = unwrapAssertions(a);
    const bUn = unwrapAssertions(b);
    if (isSimpleObject(aUn) && isSimpleObject(bUn)) {
        return true;
    }
    if (isSimpleArray(aUn) && isSimpleArray(bUn)) {
        return true;
    }
    if (
        isBinaryExpression(aUn) &&
        isBinaryExpression(bUn) &&
        aUn.operator === bUn.operator
    ) {
        return true;
    }
    const aSteps = unwindChain(aUn);
    const bSteps = unwindChain(bUn);
    if (aSteps.length === 0 || bSteps.length === 0) {
        return false;
    }
    if (
        (aSteps[0].kind === 'call' || aSteps.length > 1) &&
        headsAlign(aSteps[0], bSteps[0])
    ) {
        return true;
    }
    const aTail = aSteps.slice(1).filter(isTailStep);
    const bTail = bSteps.slice(1).filter(isTailStep);
    return pairChainTails(aTail, bTail).length > 0;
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
    const base = source.slice(baseStart, baseEnd);
    if (replacements.length === 0) {
        return base;
    }
    return applyEdits(
        base,
        replacements.map((rep) => ({
            end: rep.end - baseStart,
            start: rep.start - baseStart,
            text: rep.text,
        })),
    ).text;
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
    _displayLabel: string,
    ctx: DiffContext,
    selected: ReadonlySet<string> | null,
    applied: Set<string>,
): string {
    const cleanKey = pathKey.endsWith('/') ? pathKey.slice(0, -1) : pathKey;
    const cEls = cArr.elements as ShorelineNode[];
    const lEls = lArr.elements as ShorelineNode[];

    // Check for pure same-length permutation (e.g. `$mix([a, b])` -> `$mix([b, a])`)
    // vs standard same-length positional edits (e.g. EQ band frequency tweak).
    let isPureSameLenReorder = false;
    if (cEls.length === lEls.length && cEls.length > 1) {
        const usedL = new Set<number>();
        let allMatched = true;
        let anyMoved = false;
        for (let ci = 0; ci < cEls.length; ci++) {
            let found = -1;
            for (let li = 0; li < lEls.length; li++) {
                if (!usedL.has(li) && canonicalEqual(cEls[ci], lEls[li])) {
                    found = li;
                    break;
                }
            }
            if (found === -1) {
                allMatched = false;
                break;
            }
            usedL.add(found);
            if (found !== ci) {
                anyMoved = true;
            }
        }
        isPureSameLenReorder = allMatched && anyMoved;
    }

    if (cEls.length === lEls.length && !isPureSameLenReorder) {
        const replacements: TextReplace[] = [];
        for (let i = 0; i < cEls.length; i++) {
            const cEl = cEls[i];
            const lEl = lEls[i];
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

    if (isPureSameLenReorder) {
        const orderKey = cleanKey ? `${cleanKey}.order` : 'order';
        const facetId = makeFacetId(ctx.slotId, orderKey);
        ctx.facets.push({
            facetId,
            facetKey: orderKey,
            kind: 'modified',
            label: 'reorder',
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

    // Length-changing array diff via canonical LCS anchors + positional gap pairing.
    const lcs = computeCanonicalArrayLcs(cEls, lEls);
    const boundaries = [...lcs, { ci: cEls.length, li: lEls.length }];
    const outElements: string[] = [];
    let cCursor = 0;
    let lCursor = 0;

    for (const anchor of boundaries) {
        const gapC = anchor.ci - cCursor;
        const gapL = anchor.li - lCursor;
        const pairedGap = Math.min(gapC, gapL);

        // Pair overlapping elements inside the gap positionally
        for (let k = 0; k < pairedGap; k++) {
            const ci = cCursor + k;
            const li = lCursor + k;
            const cEl = cEls[ci];
            const lEl = lEls[li];
            const itemKey = cleanKey ? `${cleanKey}.${li}` : String(li);
            const nextText = diffAndSpliceExpr(
                cEl,
                lEl,
                itemKey,
                formatFacetLabel(itemKey),
                ctx,
                selected,
                applied,
            );
            if (selected) {
                outElements.push(nextText);
            }
        }

        // Added elements in the gap
        for (let k = pairedGap; k < gapL; k++) {
            const li = lCursor + k;
            const lEl = lEls[li];
            const itemKey = cleanKey ? `${cleanKey}.${li}` : String(li);
            const facetId = makeFacetId(ctx.slotId, itemKey);
            ctx.facets.push({
                facetId,
                facetKey: itemKey,
                kind: 'added',
                label: formatFacetLabel(itemKey),
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: lEl.end, start: lEl.start },
                    ctx.liveOffset,
                ),
            });
            if (selected && isFacetSelected(selected, facetId)) {
                applied.add(facetId);
                outElements.push(ctx.liveSource.slice(lEl.start, lEl.end));
            }
        }

        // Removed elements in the gap
        for (let k = pairedGap; k < gapC; k++) {
            const ci = cCursor + k;
            const cEl = cEls[ci];
            const itemKey = cleanKey ? `${cleanKey}.-${ci}` : `-${ci}`;
            const facetId = makeFacetId(ctx.slotId, itemKey);
            const prevLive =
                lCursor + pairedGap > 0 ? lEls[lCursor + pairedGap - 1] : null;
            const anchorOffset = prevLive
                ? prevLive.end
                : Math.min(lArr.start + 1, lArr.end);
            ctx.facets.push({
                facetId,
                facetKey: itemKey,
                kind: 'removed',
                label: 'item',
                slotId: ctx.slotId,
                span: shiftSpan(
                    { end: anchorOffset, start: anchorOffset },
                    ctx.liveOffset,
                ),
            });
            if (selected) {
                if (isFacetSelected(selected, facetId)) {
                    applied.add(facetId);
                } else {
                    outElements.push(
                        ctx.committedSource.slice(cEl.start, cEl.end),
                    );
                }
            }
        }

        // Emit the identical LCS anchor element itself
        if (anchor.ci < cEls.length && selected) {
            const cEl = cEls[anchor.ci];
            outElements.push(ctx.committedSource.slice(cEl.start, cEl.end));
        }
        cCursor = anchor.ci + 1;
        lCursor = anchor.li + 1;
    }

    if (!selected) {
        return '';
    }
    return `[${outElements.join(', ')}]`;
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

    const addedSelectedArgs: Array<{
        arg: ShorelineNode;
        facetId: string;
        idx: number;
    }> = [];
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
            addedSelectedArgs.push({ arg: lArg, facetId, idx: i });
        }
    }
    // Only splice contiguous prefix of added positional args (from `minLen` upward)
    // so selecting arg 3 without arg 2 never shifts arg 3 into parameter position 2.
    const contiguousAdded: ShorelineNode[] = [];
    let nextExpectedAdd = minLen;
    for (const item of addedSelectedArgs) {
        if (item.idx !== nextExpectedAdd) {
            break;
        }
        applied.add(item.facetId);
        contiguousAdded.push(item.arg);
        nextExpectedAdd += 1;
    }

    const removedSelectedItems: Array<{ facetId: string; idx: number }> = [];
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
            removedSelectedItems.push({ facetId, idx: i });
        }
    }
    // Only splice contiguous suffix of removed positional args (from `cArgs.length - 1` downward)
    // so removing arg 2 while keeping arg 3 never shifts arg 3 into position 2.
    const removedSelectedIdx = new Set<number>();
    let nextExpectedRemove = cArgs.length - 1;
    for (let k = removedSelectedItems.length - 1; k >= 0; k--) {
        const item = removedSelectedItems[k];
        if (item.idx !== nextExpectedRemove) {
            break;
        }
        applied.add(item.facetId);
        removedSelectedIdx.add(item.idx);
        nextExpectedRemove -= 1;
    }

    if (!selected) {
        return;
    }

    if (contiguousAdded.length === 0 && removedSelectedIdx.size === 0) {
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
    for (const added of contiguousAdded) {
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

    // Binary routing / arithmetic expressions (`$saw('c2') + $sine('g2')`, `sig * 0.5`).
    if (
        isBinaryExpression(cUn) &&
        isBinaryExpression(lUn) &&
        cUn.operator === lUn.operator
    ) {
        const lhsPrefix = cleanPrefix ? `${cleanPrefix}.lhs` : 'lhs';
        const rhsPrefix = cleanPrefix ? `${cleanPrefix}.rhs` : 'rhs';
        const nextLeft = diffAndSpliceExpr(
            cUn.left,
            lUn.left,
            lhsPrefix,
            'left',
            ctx,
            selected,
            applied,
        );
        const nextRight = diffAndSpliceExpr(
            cUn.right,
            lUn.right,
            rhsPrefix,
            'right',
            ctx,
            selected,
            applied,
        );
        if (!selected) {
            return '';
        }
        const reps: TextReplace[] = [];
        if (
            nextLeft !== ctx.committedSource.slice(cUn.left.start, cUn.left.end)
        ) {
            reps.push({
                end: cUn.left.end,
                start: cUn.left.start,
                text: nextLeft,
            });
        }
        if (
            nextRight !==
            ctx.committedSource.slice(cUn.right.start, cUn.right.end)
        ) {
            reps.push({
                end: cUn.right.end,
                start: cUn.right.start,
                text: nextRight,
            });
        }
        return applyReplacements(
            ctx.committedSource,
            cNode.start,
            cNode.end,
            reps,
        );
    }

    // Wrapping an expression in a binary op (`$saw('c2')` -> `$saw('c2') + $sine('g2')`).
    if (
        !isBinaryExpression(cUn) &&
        isBinaryExpression(lUn) &&
        !startsWithClosingParen(ctx.liveSource, lUn.left.end, lUn.end) &&
        exprsShareStructure(cUn, lUn.left)
    ) {
        const nextLeft = diffAndSpliceExpr(
            cUn,
            lUn.left,
            prefix,
            fallbackLabel,
            ctx,
            selected,
            applied,
        );
        const opKey = cleanPrefix ? `${cleanPrefix}.op` : 'op';
        const opFacetId = makeFacetId(ctx.slotId, opKey);
        const opStart = trimmedDotStart(ctx.liveSource, lUn.left.end, lUn.end);
        ctx.facets.push({
            facetId: opFacetId,
            facetKey: opKey,
            kind: 'added',
            label: `${lUn.operator} expr`,
            slotId: ctx.slotId,
            span: shiftSpan({ end: lUn.end, start: opStart }, ctx.liveOffset),
        });
        const includeOp = Boolean(
            selected && isFacetSelected(selected, opFacetId),
        );
        if (includeOp) {
            applied.add(opFacetId);
        }
        if (!selected) {
            return '';
        }
        const suffix = includeOp
            ? ctx.liveSource.slice(lUn.left.end, lUn.end)
            : '';
        return applyReplacements(ctx.committedSource, cNode.start, cNode.end, [
            { end: cUn.end, start: cUn.start, text: nextLeft + suffix },
        ]);
    }

    // Unwrapping a binary op (`$saw('c2') + $sine('g2')` -> `$saw('c2')`).
    if (
        isBinaryExpression(cUn) &&
        !isBinaryExpression(lUn) &&
        !startsWithClosingParen(ctx.committedSource, cUn.left.end, cUn.end) &&
        exprsShareStructure(cUn.left, lUn)
    ) {
        const nextLeft = diffAndSpliceExpr(
            cUn.left,
            lUn,
            prefix,
            fallbackLabel,
            ctx,
            selected,
            applied,
        );
        const opKey = cleanPrefix ? `${cleanPrefix}.op` : 'op';
        const opFacetId = makeFacetId(ctx.slotId, opKey);
        ctx.facets.push({
            facetId: opFacetId,
            facetKey: opKey,
            kind: 'removed',
            label: `${cUn.operator} expr`,
            slotId: ctx.slotId,
            span: shiftSpan({ end: lUn.end, start: lUn.end }, ctx.liveOffset),
        });
        const removeOp = Boolean(
            selected && isFacetSelected(selected, opFacetId),
        );
        if (removeOp) {
            applied.add(opFacetId);
        }
        if (!selected) {
            return '';
        }
        const suffix = removeOp
            ? ''
            : ctx.committedSource.slice(cUn.left.end, cUn.end);
        return applyReplacements(ctx.committedSource, cNode.start, cNode.end, [
            { end: cUn.end, start: cUn.start, text: nextLeft + suffix },
        ]);
    }

    // Sequence-aligned fluent chain diff & splice (handles added, removed,
    // reordered/swapped modules, head swaps, member taps, and nested param edits).
    const cSteps = unwindChain(cUn);
    const lSteps = unwindChain(lUn);
    const isChainCandidate =
        cSteps.length > 0 &&
        lSteps.length > 0 &&
        (cSteps.length > 1 ||
            lSteps.length > 1 ||
            cSteps[0].kind === 'call' ||
            lSteps[0].kind === 'call');

    if (isChainCandidate) {
        const c0 = cSteps[0];
        const l0 = lSteps[0];
        const cTail = cSteps.slice(1).filter(isTailStep);
        const lTail = lSteps.slice(1).filter(isTailStep);
        // Parenthesized receivers like `($saw('c2') + $sine('g2')).lpf(800)` have
        // `)` between `member.object.end` and `.`, so fall back cleanly to `::body`.
        const directDotsOnly =
            cTail.every((s) =>
                hasDirectDotAt(ctx.committedSource, s.dotStart, s.node.end),
            ) &&
            lTail.every((s) =>
                hasDirectDotAt(ctx.liveSource, s.dotStart, s.node.end),
            );
        const headAligned = headsAlign(c0, l0);
        const paired = directDotsOnly ? pairChainTails(cTail, lTail) : [];
        const alignedCount = directDotsOnly
            ? (headAligned ? 1 : 0) + paired.length
            : 0;

        if (alignedCount > 0) {
            const joinStep = (key: string): string => {
                if (!prefix) {
                    return key;
                }
                return prefix.endsWith('/')
                    ? `${prefix}${key}`
                    : `${prefix}/${key}`;
            };

            const pairedByC = new Map<number, number>();
            const pairedByL = new Map<number, number>();
            for (const p of paired) {
                pairedByC.set(p.ci, p.li);
                pairedByL.set(p.li, p.ci);
            }

            // Detect in-place member output tap swaps (`._wet` -> `._dry`) sitting
            // alone in the same gap between aligned steps.
            const tapSwapByC = new Map<number, { li: number; key: string }>();
            const tapSwapByL = new Map<number, number>();
            const lisIndices = computeLisIndices(paired.map((p) => p.ci));
            const monotonicAnchors = paired.filter((_, idx) =>
                lisIndices.has(idx),
            );
            const gapBounds = [
                { ci: -1, li: -1 },
                ...monotonicAnchors,
                { ci: cTail.length, li: lTail.length },
            ];
            let tapSwapCount = 0;
            for (let g = 0; g < gapBounds.length - 1; g++) {
                const cGap: number[] = [];
                for (
                    let ci = gapBounds[g].ci + 1;
                    ci < gapBounds[g + 1].ci;
                    ci++
                ) {
                    if (!pairedByC.has(ci)) {
                        cGap.push(ci);
                    }
                }
                const lGap: number[] = [];
                for (
                    let li = gapBounds[g].li + 1;
                    li < gapBounds[g + 1].li;
                    li++
                ) {
                    if (!pairedByL.has(li)) {
                        lGap.push(li);
                    }
                }
                if (
                    cGap.length === 1 &&
                    lGap.length === 1 &&
                    cTail[cGap[0]].kind === 'member' &&
                    lTail[lGap[0]].kind === 'member'
                ) {
                    tapSwapCount += 1;
                    const key =
                        tapSwapCount === 1
                            ? joinStep('tap')
                            : joinStep(`tap@${tapSwapCount}`);
                    tapSwapByC.set(cGap[0], { key, li: lGap[0] });
                    tapSwapByL.set(lGap[0], cGap[0]);
                }
            }

            // 1. Head step (`c0` vs `l0`)
            let headText = '';
            if (headAligned) {
                if (c0.kind === 'call' && l0.kind === 'call') {
                    const headReps: TextReplace[] = [];
                    diffAndSpliceCallArgs(
                        c0,
                        l0,
                        joinStep(c0.key),
                        ctx,
                        selected,
                        applied,
                        headReps,
                    );
                    if (selected) {
                        headText = applyReplacements(
                            ctx.committedSource,
                            c0.node.start,
                            c0.node.end,
                            headReps,
                        );
                    }
                } else if (c0.kind === 'base' && l0.kind === 'base') {
                    if (canonicalEqual(c0.node, l0.node)) {
                        headText = selected
                            ? ctx.committedSource.slice(
                                  c0.node.start,
                                  c0.node.end,
                              )
                            : '';
                    } else if (c0.name === 'pattern') {
                        const baseKey = joinStep('pattern');
                        const facetId = makeFacetId(ctx.slotId, baseKey);
                        ctx.facets.push({
                            facetId,
                            facetKey: baseKey,
                            kind: 'modified',
                            label: 'pattern',
                            slotId: ctx.slotId,
                            span: shiftSpan(
                                { end: l0.node.end, start: l0.node.start },
                                ctx.liveOffset,
                            ),
                        });
                        if (selected && isFacetSelected(selected, facetId)) {
                            applied.add(facetId);
                            headText = ctx.liveSource.slice(
                                l0.node.start,
                                l0.node.end,
                            );
                        } else if (selected) {
                            headText = ctx.committedSource.slice(
                                c0.node.start,
                                c0.node.end,
                            );
                        }
                    } else {
                        headText = diffAndSpliceExpr(
                            c0.node,
                            l0.node,
                            joinStep('base'),
                            'base',
                            ctx,
                            selected,
                            applied,
                        );
                    }
                }
            } else {
                const baseKey = joinStep('base');
                const facetId = makeFacetId(ctx.slotId, baseKey);
                ctx.facets.push({
                    facetId,
                    facetKey: baseKey,
                    kind: 'modified',
                    label: l0.name,
                    slotId: ctx.slotId,
                    span: shiftSpan(
                        { end: l0.node.end, start: l0.node.start },
                        ctx.liveOffset,
                    ),
                });
                if (selected && isFacetSelected(selected, facetId)) {
                    applied.add(facetId);
                    headText = ctx.liveSource.slice(l0.node.start, l0.node.end);
                } else if (selected) {
                    headText = ctx.committedSource.slice(
                        c0.node.start,
                        c0.node.end,
                    );
                }
            }

            // 2. Detect reordered/moved paired tail steps via LIS on committed indices
            const moveSelectedLive = new Set<number>();
            const pairedStepTextByC = new Map<number, string>();

            for (let idx = 0; idx < paired.length; idx++) {
                const { ci, li } = paired[idx];
                const cStep = cTail[ci];
                const lStep = lTail[li];
                if (cStep.kind === 'method' && lStep.kind === 'method') {
                    const stepReps: TextReplace[] = [];
                    diffAndSpliceCallArgs(
                        cStep,
                        lStep,
                        joinStep(cStep.key),
                        ctx,
                        selected,
                        applied,
                        stepReps,
                    );
                    if (selected) {
                        pairedStepTextByC.set(
                            ci,
                            applyReplacements(
                                ctx.committedSource,
                                cStep.dotStart,
                                cStep.node.end,
                                stepReps,
                            ),
                        );
                    }
                } else if (selected) {
                    pairedStepTextByC.set(
                        ci,
                        ctx.committedSource.slice(
                            cStep.dotStart,
                            cStep.node.end,
                        ),
                    );
                }

                if (!lisIndices.has(idx)) {
                    const orderKey = joinStep(`order.${cStep.key}`);
                    const orderFacetId = makeFacetId(ctx.slotId, orderKey);
                    const dotPos = trimmedDotStart(
                        ctx.liveSource,
                        lStep.dotStart,
                        lStep.node.end,
                    );
                    ctx.facets.push({
                        facetId: orderFacetId,
                        facetKey: orderKey,
                        kind: 'modified',
                        label: `move .${lStep.name}`,
                        slotId: ctx.slotId,
                        span: shiftSpan(
                            {
                                end: methodHeaderEnd(ctx.liveSource, lStep),
                                start: dotPos,
                            },
                            ctx.liveOffset,
                        ),
                    });
                    if (selected && isFacetSelected(selected, orderFacetId)) {
                        applied.add(orderFacetId);
                        moveSelectedLive.add(li);
                    }
                }
            }

            // 3. In-place member output tap swaps
            const tapSwapTextByC = new Map<number, string>();
            for (const [ci, info] of tapSwapByC) {
                const cStep = cTail[ci];
                const lStep = lTail[info.li];
                const facetId = makeFacetId(ctx.slotId, info.key);
                const dotPos = trimmedDotStart(
                    ctx.liveSource,
                    lStep.dotStart,
                    lStep.node.end,
                );
                ctx.facets.push({
                    facetId,
                    facetKey: info.key,
                    kind: 'modified',
                    label: `.${lStep.name}`,
                    slotId: ctx.slotId,
                    span: shiftSpan(
                        { end: lStep.node.end, start: dotPos },
                        ctx.liveOffset,
                    ),
                });
                if (selected) {
                    if (isFacetSelected(selected, facetId)) {
                        applied.add(facetId);
                        tapSwapTextByC.set(
                            ci,
                            ctx.liveSource.slice(
                                lStep.dotStart,
                                lStep.node.end,
                            ),
                        );
                    } else {
                        tapSwapTextByC.set(
                            ci,
                            ctx.committedSource.slice(
                                cStep.dotStart,
                                cStep.node.end,
                            ),
                        );
                    }
                }
            }

            // 4. Added tail steps (anywhere in the chain)
            const usedStepKeys = new Set<string>(cTail.map((step) => step.key));
            const addSelectedLive = new Set<number>();
            for (let li = 0; li < lTail.length; li++) {
                if (pairedByL.has(li) || tapSwapByL.has(li)) {
                    continue;
                }
                const lStep = lTail[li];
                let uniqueStepKey = lStep.key;
                if (usedStepKeys.has(uniqueStepKey)) {
                    let n = 2;
                    while (usedStepKeys.has(`${lStep.name}@${n}`)) {
                        n += 1;
                    }
                    uniqueStepKey = `${lStep.name}@${n}`;
                }
                usedStepKeys.add(uniqueStepKey);
                const addKey = joinStep(uniqueStepKey);
                const addFacetId = makeFacetId(ctx.slotId, addKey);
                const dotPos = trimmedDotStart(
                    ctx.liveSource,
                    lStep.dotStart,
                    lStep.node.end,
                );
                ctx.facets.push({
                    facetId: addFacetId,
                    facetKey: addKey,
                    kind: 'added',
                    label: lStep.name,
                    slotId: ctx.slotId,
                    span: shiftSpan(
                        { end: lStep.node.end, start: dotPos },
                        ctx.liveOffset,
                    ),
                });
                if (selected && isFacetSelected(selected, addFacetId)) {
                    applied.add(addFacetId);
                    addSelectedLive.add(li);
                }
            }

            // 5. Removed tail steps (anywhere in the chain)
            const remSelectedC = new Set<number>();
            for (let ci = 0; ci < cTail.length; ci++) {
                if (pairedByC.has(ci) || tapSwapByC.has(ci)) {
                    continue;
                }
                const cStep = cTail[ci];
                const remKey = joinStep(cStep.key);
                const remFacetId = makeFacetId(ctx.slotId, remKey);
                // Anchor right after the nearest surviving preceding step in liveSource.
                let anchorEnd = l0.node.end;
                for (let prevC = ci - 1; prevC >= 0; prevC--) {
                    const prevLi =
                        pairedByC.get(prevC) ?? tapSwapByC.get(prevC)?.li;
                    if (prevLi !== undefined) {
                        anchorEnd = lTail[prevLi].node.end;
                        break;
                    }
                }
                ctx.facets.push({
                    facetId: remFacetId,
                    facetKey: remKey,
                    kind: 'removed',
                    label: cStep.name,
                    slotId: ctx.slotId,
                    span: shiftSpan(
                        { end: anchorEnd, start: anchorEnd },
                        ctx.liveOffset,
                    ),
                });
                if (selected && isFacetSelected(selected, remFacetId)) {
                    applied.add(remFacetId);
                    remSelectedC.add(ci);
                }
            }

            if (!selected) {
                return '';
            }

            // 6. Reconstruct spliced chain preserving formatting & independent edits:
            //    start with committed skeleton (minus selected removals and selected moves),
            //    then insert selected additions & moves at their live positions.
            const pieces: Array<{ li: number | null; text: string }> = [];
            for (let ci = 0; ci < cTail.length; ci++) {
                if (remSelectedC.has(ci)) {
                    continue;
                }
                const tapInfo = tapSwapByC.get(ci);
                if (tapInfo) {
                    pieces.push({
                        li: tapInfo.li,
                        text: tapSwapTextByC.get(ci) ?? '',
                    });
                    continue;
                }
                const li = pairedByC.get(ci);
                if (li !== undefined) {
                    if (moveSelectedLive.has(li)) {
                        continue;
                    }
                    pieces.push({
                        li,
                        text: pairedStepTextByC.get(ci) ?? '',
                    });
                    continue;
                }
                // Unselected removal: keep original committed step slice
                const cStep = cTail[ci];
                pieces.push({
                    li: null,
                    text: ctx.committedSource.slice(
                        cStep.dotStart,
                        cStep.node.end,
                    ),
                });
            }

            for (let li = 0; li < lTail.length; li++) {
                const isAdd = addSelectedLive.has(li);
                const isMove = moveSelectedLive.has(li);
                if (!isAdd && !isMove) {
                    continue;
                }
                let insertIdx = 0;
                for (let prevLi = li - 1; prevLi >= 0; prevLi--) {
                    const foundIdx = pieces.findIndex((p) => p.li === prevLi);
                    if (foundIdx !== -1) {
                        insertIdx = foundIdx + 1;
                        break;
                    }
                }
                const text = isAdd
                    ? ctx.liveSource.slice(
                          lTail[li].dotStart,
                          lTail[li].node.end,
                      )
                    : (pairedStepTextByC.get(pairedByL.get(li)!) ?? '');
                pieces.splice(insertIdx, 0, { li, text });
            }

            const reconstructed = headText + pieces.map((p) => p.text).join('');
            return applyReplacements(
                ctx.committedSource,
                cNode.start,
                cNode.end,
                [{ end: cUn.end, start: cUn.start, text: reconstructed }],
            );
        }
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
