import { outerRange, type ShorelineNode } from '../ast';
import { indexInCode } from '../edits/sourceText';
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
    type EntryList,
} from './syntax';

type Entries = readonly (ShorelineNode | null)[];

/** LCS matching of array elements by a key function, returning matched `(ci, li)` pairs in ascending order. */
function computeArrayLcsByKey(
    cEls: Entries,
    lEls: Entries,
    keyOf: (el: ShorelineNode) => string | null,
): Array<{ ci: number; li: number }> {
    const [cKeys, lKeys] = [cEls, lEls].map((els) =>
        els.map((el) => el && keyOf(el)),
    );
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
function isPureReorder(cEls: Entries, lEls: Entries): boolean {
    if (cEls.length !== lEls.length || cEls.length < 2) {
        return false;
    }
    const usedL = new Set<number>();
    let anyMoved = false;
    for (let ci = 0; ci < cEls.length; ci++) {
        const cEl = cEls[ci];
        const found = lEls.findIndex(
            (lEl, li) =>
                !usedL.has(li) && cEl && lEl && canonicalEqual(cEl, lEl),
        );
        if (found === -1) {
            return false;
        }
        usedL.add(found);
        anyMoved ||= found !== ci;
    }
    return anyMoved;
}

/** An entry of the committed list, and the one of the live list it is now. */
interface EntryPair {
    /** Null for an entry that was added. */
    readonly ci: number | null;
    /** Null for one that was taken out. */
    readonly li: number | null;
}

/**
 * Which entry is which: each where it was if every unchanged one kept its
 * place, and otherwise by LCS anchors with the entries between them paired by
 * shape.
 */
function pairEntries(
    cEls: Entries,
    lEls: Entries,
    paramsOf: FacetParamResolver,
): EntryPair[] {
    const exact = computeArrayLcsByKey(cEls, lEls, canonicalFingerprint);
    if (cEls.length === lEls.length && exact.every(({ ci, li }) => ci === li)) {
        return cEls.map((_, i) => ({ ci: i, li: i }));
    }
    const pairs: EntryPair[] = [];
    let cCursor = 0;
    let lCursor = 0;
    /** Pairs the entries up to `cEnd` and `lEnd` in order. */
    const pairGap = (cEnd: number, lEnd: number): void => {
        while (cCursor < cEnd || lCursor < lEnd) {
            pairs.push({
                ci: cCursor < cEnd ? cCursor++ : null,
                li: lCursor < lEnd ? lCursor++ : null,
            });
        }
    };
    for (const anchor of [...exact, { ci: cEls.length, li: lEls.length }]) {
        const [cFrom, lFrom] = [cCursor, lCursor];
        const shapes = computeArrayLcsByKey(
            cEls.slice(cFrom, anchor.ci),
            lEls.slice(lFrom, anchor.li),
            (el) => arrayElementSignature(el, paramsOf),
        );
        for (const pair of shapes) {
            pairGap(cFrom + pair.ci, lFrom + pair.li);
            pairGap(cCursor + 1, lCursor + 1);
        }
        pairGap(anchor.ci, anchor.li);
        if (anchor.ci < cEls.length) {
            pairGap(cCursor + 1, lCursor + 1);
        }
    }
    return pairs;
}

/** Where the comma after an entry that is not there is. */
function holeAt(ctx: DiffContext, list: EntryList, index: number): number {
    const prior = list.elements.findLastIndex((el, i) => el && i < index);
    let at =
        prior === -1 ? list.start + 1 : outerRange(list.elements[prior]!).end;
    for (let i = Math.max(prior, 0); i < index; i++) {
        at = indexInCode(ctx.liveSource, ',', at, list.end) + 1;
    }
    return indexInCode(ctx.liveSource, ',', at, list.end);
}

/**
 * Diffs two lists entry by entry. Where the entries only moved, that is one
 * `order` facet unless `tellsMoves`. An entry whose comma is all that is left of
 * it is taken out, and a comma that nothing is before yet is one that was added.
 * `list` labels what holds the array, and is empty for a statement's own.
 */
export function diffArray(
    cArr: EntryList & { readonly elements: readonly ShorelineNode[] },
    lArr: EntryList,
    pathKey: string,
    list: string,
    ctx: DiffContext,
): void {
    const cleanKey = pathKey.endsWith('/') ? pathKey.slice(0, -1) : pathKey;
    const keyAt = (index: number | string) =>
        cleanKey ? `${cleanKey}.${index}` : String(index);
    const { elements: cEls } = cArr;
    const { elements: lEls } = lArr;
    if (!ctx.tellsMoves && isPureReorder(cEls, lEls)) {
        const label = `${list} order`.trim();
        reportFacet(ctx, keyAt('order'), 'modified', label, lArr, cArr);
        return;
    }

    const label = itemOf(list);
    const pairs = pairEntries(cEls, lEls, ctx.paramsOf);
    let before: ShorelineNode | null = null;
    for (const { ci, li } of pairs) {
        const now = li === null ? null : lEls[li];
        const was = ci === null ? null : cEls[ci];
        if (now && was) {
            ctx.diffExpr(was, now, keyAt(li!), label);
        } else if (now) {
            reportFacet(ctx, keyAt(li!), 'added', label, outerRange(now), null);
        } else if (!was) {
            const start = holeAt(ctx, lArr, li!);
            const comma = { end: start + 1, start };
            reportFacet(ctx, keyAt(li!), 'added', label, comma, null);
        } else {
            const at =
                li !== null
                    ? holeAt(ctx, lArr, li)
                    : before
                      ? outerRange(before).end
                      : lArr.start + 1;
            reportFacet(
                ctx,
                keyAt(`-${ci}`),
                'removed',
                label,
                { end: at, start: at },
                outerRange(was),
                {
                    joint:
                        li !== null
                            ? { after: '', before: '' }
                            : jointOf(
                                  ctx,
                                  at,
                                  lEls.length,
                                  before !== null,
                                  ci === 0,
                              ),
                },
            );
        }
        before = now ?? before;
    }
}
