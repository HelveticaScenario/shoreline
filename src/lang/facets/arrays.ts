import { outerRange, type ShorelineNode } from '../ast';
import { lcsPairs } from '../lcs';
import { unwrapAssertions } from '../nodeQueries';
import { unwindChain } from './chain';
import {
    committedText,
    committedWith,
    liveText,
    reportFacet,
    isSelected,
    jointOf,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { formatFacetLabel } from './ids';
import {
    canonicalEqual,
    canonicalFingerprint,
    isBinaryExpression,
    isSimpleArray,
    isSimpleObject,
} from './syntax';

type ArrayNode = ShorelineNode & {
    type: 'ArrayExpression';
    elements: (ShorelineNode | null)[];
};

/** LCS matching of array elements by a key function, returning matched `(ci, li)` pairs in ascending order. */
function computeArrayLcsByKey(
    cEls: readonly ShorelineNode[],
    lEls: readonly ShorelineNode[],
    keyOf: (el: ShorelineNode) => string | null,
): Array<{ ci: number; li: number }> {
    const cKeys = cEls.map(keyOf);
    const lKeys = lEls.map(keyOf);
    return lcsPairs(
        cEls.length,
        lEls.length,
        (i, j) => cKeys[i] !== null && cKeys[i] === lKeys[j],
    );
}

/** Structural signature used to align edited array elements inside LCS gaps before falling back positionally. */
function arrayElementSignature(node: ShorelineNode): string | null {
    const un = unwrapAssertions(node);
    if (isSimpleObject(un)) {
        return 'obj';
    }
    if (isSimpleArray(un)) {
        return 'arr';
    }
    if (isBinaryExpression(un)) {
        return `bin:${un.operator}`;
    }
    const steps = unwindChain(un);
    if (steps.length > 0) {
        const head = steps[0];
        if (head.kind === 'call') {
            return `call:${head.name}`;
        }
        if (head.kind === 'base' && head.name === 'pattern') {
            return 'pattern';
        }
        if (steps.length > 1) {
            return `chain:${head.name}`;
        }
    }
    return null;
}

/** Whether `lEls` holds the same elements as `cEls`, some moved. */
function isPureReorder(
    cEls: readonly ShorelineNode[],
    lEls: readonly ShorelineNode[],
): boolean {
    if (cEls.length !== lEls.length || cEls.length < 2) {
        return false;
    }
    const usedL = new Set<number>();
    let anyMoved = false;
    for (let ci = 0; ci < cEls.length; ci++) {
        const found = lEls.findIndex(
            (lEl, li) => !usedL.has(li) && canonicalEqual(cEls[ci], lEl),
        );
        if (found === -1) {
            return false;
        }
        usedL.add(found);
        anyMoved ||= found !== ci;
    }
    return anyMoved;
}

/**
 * Diffs two array literals: element by element when every
 * unchanged one kept its place, as one `order` facet when the elements only moved, and otherwise by LCS
 * anchors with the elements between them paired by shape.
 */
export function diffAndSpliceArray(
    cArr: ArrayNode,
    lArr: ArrayNode,
    pathKey: string,
    ctx: DiffContext,
): string {
    const appliedBefore = ctx.applied.size;
    const cleanKey = pathKey.endsWith('/') ? pathKey.slice(0, -1) : pathKey;
    const keyAt = (index: number | string) =>
        cleanKey ? `${cleanKey}.${index}` : String(index);
    const cEls = cArr.elements as ShorelineNode[];
    const lEls = lArr.elements as ShorelineNode[];
    const reordered = isPureReorder(cEls, lEls);
    const exact = computeArrayLcsByKey(cEls, lEls, canonicalFingerprint);
    const inPlace =
        cEls.length === lEls.length && exact.every(({ ci, li }) => ci === li);

    if (inPlace && !reordered) {
        const replacements: TextReplace[] = [];
        cEls.forEach((cEl, i) => {
            const lEl = lEls[i];
            if (!cEl || !lEl || canonicalEqual(cEl, lEl)) {
                return;
            }
            const itemKey = keyAt(i);
            const nextText = ctx.diffExpr(
                cEl,
                lEl,
                itemKey,
                formatFacetLabel(itemKey),
            );
            if (ctx.selected && nextText !== committedText(ctx, cEl)) {
                replacements.push({
                    end: cEl.end,
                    start: cEl.start,
                    text: nextText,
                });
            }
        });
        return ctx.selected ? committedWith(ctx, cArr, replacements) : '';
    }

    if (reordered) {
        if (takeFacet(ctx, keyAt('order'), 'modified', 'reorder', lArr, cArr)) {
            return liveText(ctx, lArr);
        }
        return ctx.selected ? committedText(ctx, cArr) : '';
    }

    const out: string[] = [];
    const emitPaired = (ci: number, li: number): void => {
        const itemKey = keyAt(li);
        const text = ctx.diffExpr(
            cEls[ci],
            lEls[li],
            itemKey,
            formatFacetLabel(itemKey),
        );
        if (ctx.selected) {
            const { end, start } = outerRange(cEls[ci]);
            out.push(
                committedWith(ctx, { end, start }, [
                    { end: cEls[ci].end, start: cEls[ci].start, text },
                ]),
            );
        }
    };
    const emitGap = (
        cStart: number,
        cEnd: number,
        lStart: number,
        lEnd: number,
    ) => {
        const paired = Math.min(cEnd - cStart, lEnd - lStart);
        for (let k = 0; k < paired; k++) {
            emitPaired(cStart + k, lStart + k);
        }
        for (let li = lStart + paired; li < lEnd; li++) {
            const itemKey = keyAt(li);
            const lEl = lEls[li];
            if (
                takeFacet(
                    ctx,
                    itemKey,
                    'added',
                    formatFacetLabel(itemKey),
                    lEl,
                    null,
                )
            ) {
                out.push(liveText(ctx, outerRange(lEl)));
            }
        }
        const prevLive = lStart + paired > 0 ? lEls[lStart + paired - 1] : null;
        const anchor = prevLive
            ? prevLive.end
            : Math.min(lArr.start + 1, lArr.end);
        for (let ci = cStart + paired; ci < cEnd; ci++) {
            const facetId = reportFacet(
                ctx,
                keyAt(`-${ci}`),
                'removed',
                'item',
                {
                    end: anchor,
                    start: anchor,
                },
                outerRange(cEls[ci]),
                jointOf(ctx, anchor, lEls.length, prevLive !== null, ci === 0),
            );
            if (isSelected(ctx, facetId)) {
                ctx.applied.add(facetId);
            } else if (ctx.selected) {
                out.push(committedText(ctx, outerRange(cEls[ci])));
            }
        }
    };

    const anchors = [...exact, { ci: cEls.length, li: lEls.length }];
    let cCursor = 0;
    let lCursor = 0;
    for (const anchor of anchors) {
        if (anchor.ci > cCursor && anchor.li > lCursor) {
            let subC = cCursor;
            let subL = lCursor;
            const shapes = computeArrayLcsByKey(
                cEls.slice(cCursor, anchor.ci),
                lEls.slice(lCursor, anchor.li),
                arrayElementSignature,
            );
            for (const pair of shapes) {
                const ci = cCursor + pair.ci;
                const li = lCursor + pair.li;
                emitGap(subC, ci, subL, li);
                emitPaired(ci, li);
                subC = ci + 1;
                subL = li + 1;
            }
            emitGap(subC, anchor.ci, subL, anchor.li);
        } else {
            emitGap(cCursor, anchor.ci, lCursor, anchor.li);
        }
        if (anchor.ci < cEls.length && ctx.selected) {
            out.push(committedText(ctx, outerRange(cEls[anchor.ci])));
        }
        cCursor = anchor.ci + 1;
        lCursor = anchor.li + 1;
    }

    if (!ctx.selected) {
        return '';
    }
    return ctx.applied.size === appliedBefore
        ? committedText(ctx, cArr)
        : `[${out.join(', ')}]`;
}
