import type { ShorelineNode } from '../ast';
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

    // Structural fallback at this expression level (or leaf value replacement).
    const isTopLevelBody = !cleanPrefix;
    if (isTopLevelBody) {
        ctx.structural = true;
    }
    const isPattern =
        lUn.type === 'TaggedTemplateExpression' && isPatternTag(lUn);
    if (
        takeFacet(
            ctx,
            isTopLevelBody ? 'body' : cleanPrefix,
            isTopLevelBody ? 'structural' : 'modified',
            isPattern ? 'pattern' : fallbackLabel,
            lNode,
        )
    ) {
        return liveText(ctx, lNode);
    }
    return ctx.selected ? committedText(ctx, cNode) : '';
}
