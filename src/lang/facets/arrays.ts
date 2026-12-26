import { outerRange, type ShorelineNode } from '../ast';
import { lcsPairs } from '../lcs';
import { unwrapAssertions } from '../nodeQueries';
import { unwindChain } from './chain';
import { jointOf, reportFacet, type DiffContext } from './context';
import { itemOf } from './ids';
import type { FacetParamResolver } from './params';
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
function arrayElementSignature(
    node: ShorelineNode,
    paramsOf: FacetParamResolver,
): string | null {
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
    const { head, tail } = unwindChain(un, paramsOf);
    if (head.kind === 'call') {
        return `call:${head.name}`;
    }
    if (head.name === 'pattern') {
        return 'pattern';
    }
    return tail.length > 0 ? `chain:${head.name}` : null;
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
 * Diffs two array literals: element by element when every unchanged one kept
 * its place, as one `order` facet when the elements only moved, and otherwise
 * by LCS anchors with the elements between them paired by shape. `list` labels
 * what holds the array, and is empty for a statement's own.
 */
export function diffArray(
    cArr: ArrayNode,
    lArr: ArrayNode,
    pathKey: string,
    list: string,
    ctx: DiffContext,
): void {
    const cleanKey = pathKey.endsWith('/') ? pathKey.slice(0, -1) : pathKey;
    const keyAt = (index: number | string) =>
        cleanKey ? `${cleanKey}.${index}` : String(index);
    const cEls = cArr.elements as ShorelineNode[];
    const lEls = lArr.elements as ShorelineNode[];
    if (isPureReorder(cEls, lEls)) {
        const label = `${list} order`.trim();
        reportFacet(ctx, keyAt('order'), 'modified', label, lArr, cArr);
        return;
    }

    const label = itemOf(list);
    const diffPair = (ci: number, li: number): void => {
        ctx.diffExpr(cEls[ci], lEls[li], keyAt(li), label);
    };
    const exact = computeArrayLcsByKey(cEls, lEls, canonicalFingerprint);
    if (cEls.length === lEls.length && exact.every(({ ci, li }) => ci === li)) {
        cEls.forEach((_, i) => diffPair(i, i));
        return;
    }

    /** Diffs the elements from `cStart` and `lStart` up to `cEnd` and `lEnd` in order. */
    const diffGap = (
        cStart: number,
        cEnd: number,
        lStart: number,
        lEnd: number,
    ): void => {
        const paired = Math.min(cEnd - cStart, lEnd - lStart);
        for (let k = 0; k < paired; k++) {
            diffPair(cStart + k, lStart + k);
        }
        for (let li = lStart + paired; li < lEnd; li++) {
            const added = outerRange(lEls[li]);
            reportFacet(ctx, keyAt(li), 'added', label, added, null);
        }
        const before = lStart + paired > 0 ? lEls[lStart + paired - 1] : null;
        const at = before ? outerRange(before).end : lArr.start + 1;
        for (let ci = cStart + paired; ci < cEnd; ci++) {
            reportFacet(
                ctx,
                keyAt(`-${ci}`),
                'removed',
                label,
                { end: at, start: at },
                outerRange(cEls[ci]),
                jointOf(ctx, at, lEls.length, before !== null, ci === 0),
            );
        }
    };

    let cCursor = 0;
    let lCursor = 0;
    for (const anchor of [...exact, { ci: cEls.length, li: lEls.length }]) {
        const [cFrom, lFrom] = [cCursor, lCursor];
        const shapes = computeArrayLcsByKey(
            cEls.slice(cFrom, anchor.ci),
            lEls.slice(lFrom, anchor.li),
            (el) => arrayElementSignature(el, ctx.paramsOf),
        );
        for (const pair of shapes) {
            const ci = cFrom + pair.ci;
            const li = lFrom + pair.li;
            diffGap(cCursor, ci, lCursor, li);
            diffPair(ci, li);
            cCursor = ci + 1;
            lCursor = li + 1;
        }
        diffGap(cCursor, anchor.ci, lCursor, anchor.li);
        cCursor = anchor.ci + 1;
        lCursor = anchor.li + 1;
    }
}
