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

/** Steps in a row of the committed chain, and those of the live chain there. */
interface Stretch {
    readonly ci: number;
    readonly cEnd: number;
    readonly li: number;
    readonly lEnd: number;
}

/** How the steps of a committed chain line up with the live chain's. */
interface ChainPlan {
    readonly headAligned: boolean;
    /** Tail steps of one kind and name, in order on both sides. */
    readonly paired: readonly Stretch[];
    /** Steps that took others' place: another step, or the same reordered. */
    readonly replaced: ReadonlyArray<Stretch & { key: string; label: string }>;
    /** Live tail steps with no committed partner. */
    readonly added: ReadonlyArray<{ li: number; key: string }>;
}

/**
 * Pairs of steps, told as the shortest stretches that are in order on both
 * sides. One with several pairs has steps in another order.
 */
function stretchesOf(pairs: ReturnType<typeof pairChainTails>): Stretch[] {
    const inOrder = pairs.map(({ ci }) => ci).sort((a, b) => a - b);
    const stretches: Stretch[] = [];
    let first = 0;
    let last = -1;
    pairs.forEach(({ ci, li }, i) => {
        last = Math.max(last, ci);
        if (last === inOrder[i]) {
            stretches.push({
                cEnd: last + 1,
                ci: inOrder[first],
                lEnd: li + 1,
                li: pairs[first].li,
            });
            first = i + 1;
        }
    });
    return stretches;
}

/** Lines up two chains, or returns null when they have nothing in common. */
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
    const pairs = pairChainTails(c.tail, l.tail);
    if (!headAligned && pairs.length === 0) {
        return null;
    }

    const usedKeys = new Set(pairs.map(({ ci }) => c.tail[ci].key));
    /** The key of a live step, numbered past those other steps have. */
    const freeKeyOf = (name: string, key = name): string => {
        let free = key;
        for (let n = 2; usedKeys.has(free); n++) {
            free = `${name}@${n}`;
        }
        usedKeys.add(free);
        return free;
    };

    // Steps in another order change the signal's routing, so the stretch they
    // are in changes as one. The first step between the same two stretches on
    // both sides is replaced in place: an output tap swap (`._wet` -> `._dry`),
    // or a method swap (`.lpf(400)` -> `.hpf(800)`), as soon as `.h` is typed.
    const paired: Stretch[] = [];
    const replaced: (Stretch & { key: string; label: string })[] = [];
    let [ci, li] = [0, 0];
    const end = {
        cEnd: c.tail.length,
        ci: c.tail.length,
        lEnd: l.tail.length,
        li: l.tail.length,
    };
    for (const next of [...stretchesOf(pairs), end]) {
        if (ci < next.ci && li < next.li) {
            const { key, kind, name } = l.tail[li];
            const isMethod = kind === 'method' || c.tail[ci].kind === 'method';
            replaced.push({
                cEnd: ci + 1,
                ci,
                key: isMethod ? freeKeyOf(name, key) : freeKeyOf('tap'),
                lEnd: li + 1,
                li,
                label: isMethod ? name : `.${name}`,
            });
        }
        if (next.cEnd > next.ci + 1) {
            const key = freeKeyOf('order');
            replaced.push({ ...next, key, label: 'order' });
        } else if (next !== end) {
            paired.push(next);
        }
        [ci, li] = [next.cEnd, next.lEnd];
    }

    const kept = [...paired, ...replaced];
    c.tail.forEach((step, i) => {
        if (!kept.some((each) => each.ci <= i && i < each.cEnd)) {
            usedKeys.add(step.key);
        }
    });
    const added = l.tail.flatMap(({ key, name }, i) =>
        kept.some((each) => each.li <= i && i < each.lEnd)
            ? []
            : [{ key: freeKeyOf(name, key), li: i }],
    );
    return { added, headAligned, paired, replaced };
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
    source: string,
    ctx: DiffContext,
): void {
    if (!isAligned) {
        const isNamed = l.kind === 'call' || l.name === 'pattern';
        const label = isNamed ? l.name : source;
        reportFacet(ctx, keyAt('base'), 'modified', label, l.outer, c.outer);
    } else if (c.kind === 'call' && l.kind === 'call') {
        diffCallArgs(c, l, keyAt(c.key), ctx);
    } else if (c.name !== 'pattern') {
        ctx.diffExpr(c.node, l.node, keyAt('base'), source);
    } else if (!canonicalEqual(c.node, l.node)) {
        const key = keyAt('pattern');
        reportFacet(ctx, key, 'modified', 'pattern', l.node, c.node);
    }
}

/**
 * Diffs two fluent chains step by step: added, removed and swapped steps,
 * member taps, and argument edits each change as their own facet. `label` names
 * what the chain is the value of. Returns false, with nothing reported, when the
 * chains do not line up.
 */
export function diffChain(
    cUn: ShorelineNode,
    lUn: ShorelineNode,
    prefix: string,
    label: string,
    ctx: DiffContext,
): boolean {
    const c = unwindChain(cUn, ctx.paramsOf);
    const l = unwindChain(lUn, ctx.paramsOf);
    const plan = planChain(c, l);
    if (!plan) {
        return false;
    }
    const path = !prefix || prefix.endsWith('/') ? prefix : `${prefix}/`;
    const keyAt = (key: string) => path + key;
    const cSpan = (step: TailStep) => stepSpan(ctx.committedSource, step);
    const lSpan = (step: TailStep) => stepSpan(ctx.liveSource, step);

    diffHead(c.head, l.head, plan.headAligned, keyAt, label, ctx);
    for (const { ci, li } of plan.paired) {
        const cStep = c.tail[ci];
        const lStep = l.tail[li];
        if (cStep.kind === 'method' && lStep.kind === 'method') {
            diffCallArgs(cStep, lStep, keyAt(cStep.key), ctx);
        }
    }
    for (const { cEnd, ci, key, label: what, lEnd, li } of plan.replaced) {
        const isOrder = cEnd > ci + 1;
        reportFacet(
            ctx,
            keyAt(key),
            isOrder ? 'structural' : 'modified',
            what,
            { end: l.tail[lEnd - 1].node.end, start: lSpan(l.tail[li]).start },
            { end: c.tail[cEnd - 1].node.end, start: cSpan(c.tail[ci]).start },
        );
    }
    for (const { key, li } of plan.added) {
        const step = l.tail[li];
        reportFacet(ctx, keyAt(key), 'added', step.name, lSpan(step), null);
    }

    // A removed step spans the gap in the live text where it was, from the
    // nearest step before it that is left to the next live step's `.`.
    const kept = [...plan.paired, ...plan.replaced];
    let next = 0;
    let start = l.head.outer.end;
    c.tail.forEach((step, i) => {
        const stretch = kept.find(({ cEnd, ci }) => ci <= i && i < cEnd);
        if (stretch) {
            next = stretch.lEnd;
            start = l.tail[next - 1].node.end;
            return;
        }
        const end = next < l.tail.length ? lSpan(l.tail[next]).start : start;
        const key = keyAt(step.key);
        const gap = { end, start };
        reportFacet(ctx, key, 'removed', step.name, gap, cSpan(step));
    });
    return true;
}
