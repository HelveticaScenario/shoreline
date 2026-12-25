import type { ShorelineNode, SourceSpan } from '../ast';
import { diffCallArgs } from './callArgs';
import {
    pairChainTails,
    unwindChain,
    type Chain,
    type ChainHead,
    type TailStep,
} from './chain';
import { reportFacet, type DiffContext } from './context';
import { canonicalEqual, skipTrivia } from './syntax';

/** How the steps of a committed chain line up with the live chain's. */
interface ChainPlan {
    readonly headAligned: boolean;
    /** Tail steps of one kind and name, in order on both sides. */
    readonly paired: ReadonlyArray<{ ci: number; li: number }>;
    /** Tail steps that took another's place. */
    readonly swapped: ReadonlyArray<{ ci: number; li: number; key: string }>;
    /** Live tail steps with no committed partner. */
    readonly added: ReadonlyArray<{ li: number; key: string }>;
}

/**
 * Lines up two chains, or returns null when they do not line up: steps that
 * changed order change the signal's routing, so the whole expression changes
 * as one facet.
 */
function planChain(c: Chain, l: Chain): ChainPlan | null {
    if (
        c.tail.length === 0 &&
        l.tail.length === 0 &&
        c.head.kind !== 'call' &&
        l.head.kind !== 'call'
    ) {
        return null;
    }
    const headAligned =
        c.head.kind === l.head.kind && c.head.name === l.head.name;
    const paired = pairChainTails(c.tail, l.tail);
    const isMonotonic = paired.every(
        (p, idx) => idx === 0 || p.ci > paired[idx - 1].ci,
    );
    if (!isMonotonic || (!headAligned && paired.length === 0)) {
        return null;
    }

    const usedKeys = new Set(paired.map(({ ci }) => c.tail[ci].key));
    /** The key of a live step, numbered past those other steps have. */
    const freeKeyOf = ({ key, name }: TailStep): string => {
        let free = key;
        for (let n = 2; usedKeys.has(free); n++) {
            free = `${name}@${n}`;
        }
        usedKeys.add(free);
        return free;
    };

    // A step alone between the same two pairs on both sides is replaced in
    // place: an output tap swap (`._wet` -> `._dry`) or a method swap
    // (`.lpf(400)` -> `.hpf(800)`).
    const swapped: { ci: number; li: number; key: string }[] = [];
    let taps = 0;
    let [ci, li] = [0, 0];
    for (const next of [...paired, { ci: c.tail.length, li: l.tail.length }]) {
        const isAlone = next.ci === ci + 1 && next.li === li + 1;
        if (isAlone && c.tail[ci].kind === l.tail[li].kind) {
            if (l.tail[li].kind === 'method') {
                swapped.push({ ci, key: freeKeyOf(l.tail[li]), li });
            } else {
                taps += 1;
                swapped.push({
                    ci,
                    key: taps === 1 ? 'tap' : `tap@${taps}`,
                    li,
                });
            }
        }
        [ci, li] = [next.ci + 1, next.li + 1];
    }

    const kept = [...paired, ...swapped];
    const keptC = new Set(kept.map((pair) => pair.ci));
    const keptL = new Set(kept.map((pair) => pair.li));
    c.tail.forEach((step, i) => {
        if (!keptC.has(i)) {
            usedKeys.add(step.key);
        }
    });
    const added = l.tail.flatMap((step, i) =>
        keptL.has(i) ? [] : [{ key: freeKeyOf(step), li: i }],
    );
    return { added, headAligned, paired, swapped };
}

/** The span of a tail step from its `.`, past any comment before it. */
function stepSpan(source: string, { dotStart, node }: TailStep): SourceSpan {
    return { end: node.end, start: skipTrivia(source, dotStart, node.end) };
}

function diffHead(
    c: ChainHead,
    l: ChainHead,
    isAligned: boolean,
    keyAt: (key: string) => string,
    ctx: DiffContext,
): void {
    if (!isAligned) {
        reportFacet(ctx, keyAt('base'), 'modified', l.name, l.outer, c.outer);
    } else if (c.kind === 'call' && l.kind === 'call') {
        diffCallArgs(c, l, keyAt(c.key), ctx);
    } else if (c.name !== 'pattern') {
        ctx.diffExpr(c.node, l.node, keyAt('base'), 'base');
    } else if (!canonicalEqual(c.node, l.node)) {
        const key = keyAt('pattern');
        reportFacet(ctx, key, 'modified', 'pattern', l.node, c.node);
    }
}

/**
 * Diffs two fluent chains step by step: added, removed and swapped steps,
 * member taps, and argument edits each change as their own facet. Returns
 * false, with nothing reported, when the chains do not line up.
 */
export function diffChain(
    cUn: ShorelineNode,
    lUn: ShorelineNode,
    prefix: string,
    ctx: DiffContext,
): boolean {
    const c = unwindChain(cUn);
    const l = unwindChain(lUn);
    const plan = planChain(c, l);
    if (!plan) {
        return false;
    }
    const path = !prefix || prefix.endsWith('/') ? prefix : `${prefix}/`;
    const keyAt = (key: string) => path + key;
    const cSpan = (step: TailStep) => stepSpan(ctx.committedSource, step);
    const lSpan = (step: TailStep) => stepSpan(ctx.liveSource, step);

    diffHead(c.head, l.head, plan.headAligned, keyAt, ctx);
    for (const { ci, li } of plan.paired) {
        const cStep = c.tail[ci];
        const lStep = l.tail[li];
        if (cStep.kind === 'method' && lStep.kind === 'method') {
            diffCallArgs(cStep, lStep, keyAt(cStep.key), ctx);
        }
    }
    for (const { ci, key, li } of plan.swapped) {
        const step = l.tail[li];
        const label = step.kind === 'member' ? `.${step.name}` : step.name;
        const committed = cSpan(c.tail[ci]);
        reportFacet(ctx, keyAt(key), 'modified', label, lSpan(step), committed);
    }
    for (const { key, li } of plan.added) {
        const step = l.tail[li];
        reportFacet(ctx, keyAt(key), 'added', step.name, lSpan(step), null);
    }

    // A removed step spans the gap in the live text where it was, from the
    // nearest step before it that is left to the next live step's `.`.
    const liveOf = new Map(
        [...plan.paired, ...plan.swapped].map(({ ci, li }) => [ci, li]),
    );
    let next = 0;
    let start = l.head.outer.end;
    c.tail.forEach((step, ci) => {
        const li = liveOf.get(ci);
        if (li !== undefined) {
            next = li + 1;
            start = l.tail[li].node.end;
            return;
        }
        const end = next < l.tail.length ? lSpan(l.tail[next]).start : start;
        const key = keyAt(step.key);
        const gap = { end, start };
        reportFacet(ctx, key, 'removed', step.name, gap, cSpan(step));
    });
    return true;
}
