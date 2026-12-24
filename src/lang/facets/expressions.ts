import { outerRange, type ShorelineNode } from '../ast';
import { isPatternTag } from '../astLiterals';
import { unwrapAssertions } from '../nodeQueries';
import { diffAndSpliceArray } from './arrays';
import { diffAndSpliceChain } from './chainSplice';
import {
    committedText,
    committedWith,
    liveText,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { diffAndSpliceObject } from './objects';
import {
    canonicalEqual,
    isBinaryExpression,
    isSimpleArray,
    isSimpleObject,
    sameMeaning,
} from './syntax';

/** The committed `node` with `inner`, a node inside it, replaced by `text`. */
function committedAround(
    ctx: DiffContext,
    node: ShorelineNode,
    inner: ShorelineNode,
    text: string,
): string {
    return committedWith(ctx, node, [
        { end: inner.end, start: inner.start, text },
    ]);
}

/**
 * Diffs two expressions at facet path `prefix` (a trailing `/` marks a chain
 * position) and returns the committed expression with the selected facets
 * spliced in, or '' when only reporting.
 */
export function diffAndSpliceExpr(
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    prefix: string,
    fallbackLabel: string,
    ctx: DiffContext,
): string {
    if (canonicalEqual(cNode, lNode)) {
        return ctx.selected ? committedText(ctx, cNode) : '';
    }

    const cUn = unwrapAssertions(cNode);
    const lUn = unwrapAssertions(lNode);
    const cleanPrefix = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;

    if (isSimpleObject(cUn) && isSimpleObject(lUn)) {
        const text = diffAndSpliceObject(cUn, lUn, cleanPrefix, ctx);
        return ctx.selected ? committedAround(ctx, cNode, cUn, text) : '';
    }

    if (isSimpleArray(cUn) && isSimpleArray(lUn)) {
        const text = diffAndSpliceArray(cUn, lUn, cleanPrefix, ctx);
        return ctx.selected ? committedAround(ctx, cNode, cUn, text) : '';
    }

    // Binary routing / arithmetic expressions (`$saw('c2') + $sine('g2')`, `sig * 0.5`).
    if (
        isBinaryExpression(cUn) &&
        isBinaryExpression(lUn) &&
        cUn.operator === lUn.operator
    ) {
        const sides = [
            ['lhs', 'left', cUn.left, lUn.left],
            ['rhs', 'right', cUn.right, lUn.right],
        ] as const;
        const replacements: TextReplace[] = [];
        for (const [key, label, cSide, lSide] of sides) {
            const text = diffAndSpliceExpr(
                cSide,
                lSide,
                cleanPrefix ? `${cleanPrefix}.${key}` : key,
                label,
                ctx,
            );
            if (ctx.selected && text !== committedText(ctx, cSide)) {
                replacements.push({ end: cSide.end, start: cSide.start, text });
            }
        }
        return ctx.selected ? committedWith(ctx, cNode, replacements) : '';
    }

    const chain = diffAndSpliceChain(cUn, lUn, prefix, ctx);
    if (chain !== null) {
        return ctx.selected ? committedAround(ctx, cNode, cUn, chain) : '';
    }

    const isPattern =
        lUn.type === 'TaggedTemplateExpression' && isPatternTag(lUn);
    if (
        cleanPrefix
            ? takeFacet(
                  ctx,
                  cleanPrefix,
                  'modified',
                  isPattern ? 'pattern' : fallbackLabel,
                  lNode,
                  cNode,
              )
            : takeBody(ctx, cNode, lNode, isPattern ? 'pattern' : fallbackLabel)
    ) {
        return liveText(ctx, outerRange(lNode));
    }
    return ctx.selected ? committedText(ctx, cNode) : '';
}

function takeBody(
    ctx: DiffContext,
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    label: string,
): boolean {
    return takeFacet(ctx, 'body', 'structural', label, lNode, cNode);
}

/**
 * Diffs a statement's root expression as `diffAndSpliceExpr` does. A change
 * no facet stands for, such as `$delay` to `delay`, changes it whole.
 */
export function diffAndSpliceRoot(
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    label: string,
    ctx: DiffContext,
): string {
    const reported = ctx.facets.length;
    const text = diffAndSpliceExpr(cNode, lNode, '', label, ctx);
    if (ctx.facets.length > reported || sameMeaning(cNode, lNode)) {
        return text;
    }
    return takeBody(ctx, cNode, lNode, label)
        ? liveText(ctx, outerRange(lNode))
        : text;
}
