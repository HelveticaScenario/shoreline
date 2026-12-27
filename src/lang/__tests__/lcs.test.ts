import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { lcsGaps, lcsPairs } from '../lcs';

/** Both sequences by the parts they have between gaps and in them. */
function partsOf(c: readonly string[], l: readonly string[]) {
    let comparisons = 0;
    const gaps = lcsGaps(c.length, l.length, (i, j) => {
        comparisons += 1;
        return c[i] === l[j];
    });
    const without = (all: readonly string[], key: 'c' | 'l') =>
        gaps.reduceRight(
            (rest, gap) =>
                rest.toSpliced(gap[key].start, gap[key].end - gap[key].start),
            [...all],
        );
    return { comparisons, gaps, kept: [without(c, 'c'), without(l, 'l')] };
}

describe('lcsGaps', () => {
    it('keeps the most it can of two long sequences', () => {
        const some = fc.array(fc.constantFrom('a', 'b', 'c'), {
            maxLength: 12,
        });
        const middle = Array.from({ length: 1500 }, (_, i) => String(i));
        void fc.assert(
            fc.property(some, some, some, some, (c1, c2, l1, l2) => {
                const shared = (c: string[], l: string[]) =>
                    lcsPairs(c.length, l.length, (i, j) => c[i] === l[j])
                        .length;
                const { kept } = partsOf(
                    [...c1, ...middle, ...c2],
                    [...l1, ...middle, ...l2],
                );
                expect(kept[0]).toEqual(kept[1]);
                expect(kept[0]).toHaveLength(
                    shared(c1, l1) + middle.length + shared(c2, l2),
                );
            }),
        );
    });

    it('compares a bounded number of elements, whatever the sequences', () => {
        const length = 5000;
        const c = Array.from({ length }, (_, i) => `c${i % 7}`);
        const l = Array.from({ length }, (_, i) => `l${i % 7}`);
        const { comparisons, gaps } = partsOf(c, l);
        expect(gaps).toEqual([
            { c: { end: length, start: 0 }, l: { end: length, start: 0 } },
        ]);
        expect(comparisons).toBeLessThan(5_000_000);
    });
});
