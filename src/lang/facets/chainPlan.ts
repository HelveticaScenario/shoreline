import type { ShorelineNode } from '../ast';
import {
    headsAlign,
    isTailStep,
    pairChainTails,
    unwindChain,
    type ChainStep,
    type TailStep,
} from './chain';

/** A step that stands alone in a gap on both sides, replaced in place. */
export interface StepSwap {
    readonly li: number;
    readonly key: string;
    readonly label: string;
}

/** How the steps of a committed chain line up with the live chain's. */
export interface ChainPlan {
    readonly c0: ChainStep;
    readonly l0: ChainStep;
    readonly cTail: readonly TailStep[];
    readonly lTail: readonly TailStep[];
    readonly headAligned: boolean;
    /** Tail steps paired by kind and name, in live order. */
    readonly paired: ReadonlyArray<{ ci: number; li: number }>;
    /** Whether some paired steps changed places. */
    readonly isReordered: boolean;
    readonly pairedByC: ReadonlyMap<number, number>;
    readonly pairedByL: ReadonlyMap<number, number>;
    readonly swapByC: ReadonlyMap<number, StepSwap>;
    readonly swapByL: ReadonlyMap<number, number>;
    /** The facet key of a chain step under the expression's prefix. */
    readonly joinStep: (key: string) => string;
    /** A step key no other step of the chain has, preferring `preferredKey`. */
    readonly allocateStepKey: (
        baseName: string,
        preferredKey: string,
    ) => string;
}

/** The unpaired indexes strictly between two pairs on one side. */
function gapOf(
    from: number,
    to: number,
    paired: ReadonlyMap<number, number>,
): number[] {
    const out: number[] = [];
    for (let i = from + 1; i < to; i++) {
        if (!paired.has(i)) {
            out.push(i);
        }
    }
    return out;
}

/**
 * Lines up two fluent chains, or returns null when they have nothing in
 * common to line up.
 */
export function planChain(
    cUn: ShorelineNode,
    lUn: ShorelineNode,
    prefix: string,
): ChainPlan | null {
    const cSteps = unwindChain(cUn);
    const lSteps = unwindChain(lUn);
    if (
        cSteps.length === 0 ||
        lSteps.length === 0 ||
        (cSteps.length === 1 &&
            lSteps.length === 1 &&
            cSteps[0].kind !== 'call' &&
            lSteps[0].kind !== 'call')
    ) {
        return null;
    }
    const [c0, l0] = [cSteps[0], lSteps[0]];
    const cTail = cSteps.slice(1).filter(isTailStep);
    const lTail = lSteps.slice(1).filter(isTailStep);
    const headAligned = headsAlign(c0, l0);
    const paired = pairChainTails(cTail, lTail);
    if (!headAligned && paired.length === 0) {
        return null;
    }
    const isReordered = paired.some(
        (p, idx) => idx > 0 && p.ci < paired[idx - 1].ci,
    );

    const pairedByC = new Map(paired.map(({ ci, li }) => [ci, li]));
    const pairedByL = new Map(paired.map(({ ci, li }) => [li, ci]));
    const joinStep = (key: string): string =>
        !prefix
            ? key
            : prefix.endsWith('/')
              ? `${prefix}${key}`
              : `${prefix}/${key}`;
    const usedStepKeys = new Set(paired.map(({ ci }) => cTail[ci].key));
    const allocateStepKey = (baseName: string, preferredKey: string) => {
        let candidate = preferredKey;
        for (let n = 2; usedStepKeys.has(candidate); n++) {
            candidate = `${baseName}@${n}`;
        }
        usedStepKeys.add(candidate);
        return candidate;
    };

    // A step alone in the same gap on both sides is replaced in place: an
    // output tap swap (`._wet` -> `._dry`) or a method swap (`.lpf(400)` ->
    // `.hpf(800)`). Where steps changed places there are no gaps to compare.
    const swapByC = new Map<number, StepSwap>();
    const swapByL = new Map<number, number>();
    const bounds = isReordered
        ? []
        : [
              { ci: -1, li: -1 },
              ...paired,
              { ci: cTail.length, li: lTail.length },
          ];
    let tapSwaps = 0;
    for (let g = 0; g < bounds.length - 1; g++) {
        const cGap = gapOf(bounds[g].ci, bounds[g + 1].ci, pairedByC);
        const lGap = gapOf(bounds[g].li, bounds[g + 1].li, pairedByL);
        if (cGap.length !== 1 || lGap.length !== 1) {
            continue;
        }
        const [ci, li] = [cGap[0], lGap[0]];
        const [cOnly, lOnly] = [cTail[ci], lTail[li]];
        if (cOnly.kind !== lOnly.kind) {
            continue;
        }
        if (cOnly.kind === 'member') {
            tapSwaps += 1;
            const key = tapSwaps === 1 ? 'tap' : `tap@${tapSwaps}`;
            swapByC.set(ci, {
                key: joinStep(key),
                label: `.${lOnly.name}`,
                li,
            });
        } else {
            const key = allocateStepKey(lOnly.name, lOnly.key);
            swapByC.set(ci, { key: joinStep(key), label: lOnly.name, li });
        }
        swapByL.set(li, ci);
    }
    cTail.forEach((step, ci) => {
        if (!pairedByC.has(ci) && !swapByC.has(ci)) {
            usedStepKeys.add(step.key);
        }
    });

    return {
        allocateStepKey,
        c0,
        cTail,
        headAligned,
        isReordered,
        joinStep,
        l0,
        lTail,
        paired,
        pairedByC,
        pairedByL,
        swapByC,
        swapByL,
    };
}
