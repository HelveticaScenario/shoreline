import type { ShorelineNode } from '../ast';
import { diffAndSpliceCallArgs } from './callArgs';
import { planChain, type ChainPlan } from './chainPlan';
import {
    committedText,
    committedWith,
    liveText,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { canonicalEqual, skipTrivia } from './syntax';

/** Expressions a `.` after them would bind into. */
const NEEDS_PARENS: ReadonlySet<string> = new Set([
    'ArrowFunctionExpression',
    'AwaitExpression',
    'BinaryExpression',
    'ConditionalExpression',
    'LogicalExpression',
    'UnaryExpression',
]);

/** The text of a tail step from its `.` to its end. */
function stepText(
    source: string,
    step: { dotStart: number; node: ShorelineNode },
): string {
    return source.slice(step.dotStart, step.node.end);
}

/** The span of a tail step from its `.`, past any comment before it. */
function stepSpan(
    source: string,
    step: { dotStart: number; node: ShorelineNode },
) {
    return {
        end: step.node.end,
        start: skipTrivia(source, step.dotStart, step.node.end),
    };
}

/** Diffs the chain's head step and returns its spliced committed text. */
function spliceHead(plan: ChainPlan, ctx: DiffContext): string {
    const { c0, l0, joinStep } = plan;
    if (c0.kind === 'method' || c0.kind === 'member') {
        return '';
    }
    if (l0.kind === 'method' || l0.kind === 'member') {
        return '';
    }
    const around = (text: string) =>
        committedWith(ctx, c0.outer, [
            { end: c0.node.end, start: c0.node.start, text },
        ]);
    const committed = () => (ctx.selected ? committedText(ctx, c0.outer) : '');
    if (!plan.headAligned) {
        return takeFacet(
            ctx,
            joinStep('base'),
            'modified',
            l0.name,
            l0.node,
            c0.outer,
        )
            ? liveText(ctx, l0.outer)
            : committed();
    }
    if (c0.kind === 'call' && l0.kind === 'call') {
        const replacements: TextReplace[] = [];
        diffAndSpliceCallArgs(c0, l0, joinStep(c0.key), ctx, replacements);
        return ctx.selected ? committedWith(ctx, c0.outer, replacements) : '';
    }
    if (canonicalEqual(c0.node, l0.node)) {
        return committed();
    }
    if (c0.name === 'pattern') {
        return takeFacet(
            ctx,
            joinStep('pattern'),
            'modified',
            'pattern',
            l0.node,
            c0.node,
        )
            ? liveText(ctx, l0.outer)
            : committed();
    }
    const text = ctx.diffExpr(c0.node, l0.node, joinStep('base'), 'base');
    return ctx.selected ? around(text) : '';
}

/** The spliced text of each committed tail step that pairs with a live one. */
function splicePairedSteps(
    plan: ChainPlan,
    ctx: DiffContext,
): Map<number, string> {
    const out = new Map<number, string>();
    for (const { ci, li } of plan.paired) {
        const cStep = plan.cTail[ci];
        const lStep = plan.lTail[li];
        if (cStep.kind === 'method' && lStep.kind === 'method') {
            const replacements: TextReplace[] = [];
            diffAndSpliceCallArgs(
                cStep,
                lStep,
                plan.joinStep(cStep.key),
                ctx,
                replacements,
            );
            if (ctx.selected) {
                out.set(
                    ci,
                    committedWith(
                        ctx,
                        { end: cStep.node.end, start: cStep.dotStart },
                        replacements,
                    ),
                );
            }
        } else if (ctx.selected) {
            out.set(ci, stepText(ctx.committedSource, cStep));
        }
    }
    for (const [ci, swap] of plan.swapByC) {
        const lStep = plan.lTail[swap.li];
        const taken = takeFacet(
            ctx,
            swap.key,
            'modified',
            swap.label,
            stepSpan(ctx.liveSource, lStep),
            stepSpan(ctx.committedSource, plan.cTail[ci]),
        );
        if (ctx.selected) {
            out.set(
                ci,
                taken
                    ? stepText(ctx.liveSource, lStep)
                    : stepText(ctx.committedSource, plan.cTail[ci]),
            );
        }
    }
    return out;
}

/** Reports the live steps with no committed partner; returns the selected ones. */
function takeAddedSteps(plan: ChainPlan, ctx: DiffContext): Set<number> {
    const taken = new Set<number>();
    plan.lTail.forEach((lStep, li) => {
        if (plan.pairedByL.has(li) || plan.swapByL.has(li)) {
            return;
        }
        const key = plan.joinStep(plan.allocateStepKey(lStep.name, lStep.key));
        if (
            takeFacet(
                ctx,
                key,
                'added',
                lStep.name,
                stepSpan(ctx.liveSource, lStep),
                null,
            )
        ) {
            taken.add(li);
        }
    });
    return taken;
}

/**
 * Reports the committed steps with no live partner; returns the selected
 * ones. Each spans the gap in the live text where the step was, from the
 * nearest surviving step before it to the next live step's `.`.
 */
function takeRemovedSteps(
    plan: ChainPlan,
    ctx: DiffContext,
    lEnd: number,
): Set<number> {
    const taken = new Set<number>();
    const headEnd = 'outer' in plan.l0 ? plan.l0.outer.end : plan.l0.node.end;
    plan.cTail.forEach((cStep, ci) => {
        if (plan.pairedByC.has(ci) || plan.swapByC.has(ci)) {
            return;
        }
        let prevLi = -1;
        for (let prevC = ci - 1; prevC >= 0; prevC--) {
            const li = plan.pairedByC.get(prevC) ?? plan.swapByC.get(prevC)?.li;
            if (li !== undefined) {
                prevLi = li;
                break;
            }
        }
        const anchor = prevLi >= 0 ? plan.lTail[prevLi].node.end : headEnd;
        const next = plan.lTail[prevLi + 1];
        const gapEnd = next ? stepSpan(ctx.liveSource, next).start : lEnd;
        const span = { end: Math.max(anchor, gapEnd), start: anchor };
        if (
            takeFacet(
                ctx,
                plan.joinStep(cStep.key),
                'removed',
                cStep.name,
                span,
                stepSpan(ctx.committedSource, cStep),
            )
        ) {
            taken.add(ci);
        }
    });
    return taken;
}

/**
 * Diffs two fluent chains step by step: added, removed and swapped steps,
 * member taps, and argument edits each change as their own facet. Returns the
 * spliced committed chain, or null when the chains do not line up.
 */
export function diffAndSpliceChain(
    cUn: ShorelineNode,
    lUn: ShorelineNode,
    prefix: string,
    ctx: DiffContext,
): string | null {
    const plan = planChain(cUn, lUn, prefix);
    if (!plan) {
        return null;
    }
    const headText = spliceHead(plan, ctx);
    const stepTexts = splicePairedSteps(plan, ctx);
    const added = takeAddedSteps(plan, ctx);
    const removed = takeRemovedSteps(plan, ctx, lUn.end);
    if (!ctx.selected) {
        return '';
    }

    // The committed steps, less the removed ones, with each added step after
    // the step before it in the live chain.
    const pieces: Array<{ li: number | null; text: string }> = [];
    plan.cTail.forEach((cStep, ci) => {
        if (removed.has(ci)) {
            return;
        }
        pieces.push({
            li: plan.swapByC.get(ci)?.li ?? plan.pairedByC.get(ci) ?? null,
            text: stepTexts.get(ci) ?? stepText(ctx.committedSource, cStep),
        });
    });
    for (const li of [...added].sort((a, b) => a - b)) {
        let at = 0;
        for (let prevLi = li - 1; prevLi >= 0; prevLi--) {
            const found = pieces.findIndex((p) => p.li === prevLi);
            if (found !== -1) {
                at = found + 1;
                break;
            }
        }
        pieces.splice(at, 0, {
            li,
            text: stepText(ctx.liveSource, plan.lTail[li]),
        });
    }
    // A bare committed head takes the parentheses its first step needs.
    const head =
        pieces.length > 0 &&
        plan.cTail.length === 0 &&
        NEEDS_PARENS.has(plan.c0.node.type)
            ? `(${headText})`
            : headText;
    return head + pieces.map((p) => p.text).join('');
}
