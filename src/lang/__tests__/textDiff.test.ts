import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffEdits, layoutHunksOf } from '../textDiff';
import { applyEdits } from '../textEdit';

/** `before` with what each edit to it takes out in `[]` and puts in in `{}`. */
const shown = (before: string, after: string) =>
    diffEdits(before, after).reduceRight(
        (text, { end, start, text: added }) =>
            `${text.slice(0, start)}[${text.slice(start, end)}]{${added}}${text.slice(end)}`,
        before,
    );

describe('diffEdits', () => {
    it.each([
        ['a: $saw(1)', 'a: $saw(1)', 'a: $saw(1)'],
        ['a: $saw(100)', 'a: $saw(200)', 'a: $saw([100]{200})'],
        ['a: $f(1, 2, 3)', 'a: $f(4, 2, 5)', 'a: $f([1]{4}, 2, [3]{5})'],
        ['a: 1\nb: 2\nc: 3', 'a: 9\nb: 2\nc: 8', 'a: [1]{9}\nb: 2\nc: [3]{8}'],
        ['a: 1\nc: 3', 'a: 1\nb: 2\nc: 3', 'a: 1\n[]{b: 2\n}c: 3'],
        ['a: 1.5', 'a: 1.25', 'a: [1.5]{1.25}'],
        ["a: '😀'", "a: '😁'", "a: '[😀]{😁}'"],
        ['', 'a: 1', '[]{a: 1}'],
        ['a: 1\r\nb', 'a: 1\nb', 'a: 1[\r\n]{\n}b'],
        ['a: 1\nb', 'a: 1\r\nb', 'a: 1[\n]{\r\n}b'],
    ])('turns %j into %j', (before, after, expected) => {
        expect(shown(before, after)).toBe(expected);
    });

    it.each([
        ['in lines that all differ', (i: number) => `t${i}: $saw(${i})`, '\n'],
        ['in lines that are all alike', () => 't: $saw(1)', '\n'],
        ['in one line', (i: number) => `$saw(${i}),`, ' '],
    ])('tells two far-apart changes from each other %s', (_, piece, join) => {
        const pieces = Array.from({ length: 5000 }, (_each, i) => piece(i));
        const text = (first: string, last: string) =>
            [first, ...pieces, last].join(join);
        expect(diffEdits(text('a', 'b'), text('c', 'd'))).toEqual([
            { end: 1, start: 0, text: 'c' },
            {
                end: text('a', 'b').length,
                start: text('a', 'b').length - 1,
                text: 'd',
            },
        ]);
    });

    it.each([
        [
            'a line that moved up',
            '\n\nb: $f(1,2)\nc: 1\n',
            'b: $f(1, 2)\nc: 1\n',
        ],
        ['a chain on one line', 'a: $f()\n  .g()\n  .h()', 'a: $f().g().h()'],
        [
            'quotes and a comma',
            'a: $f("x", { b: 1 })',
            "a: $f('x', {\n  b: 1,\n})",
        ],
    ])('finds only layout between the words of %s', (_, before, after) => {
        const hunks = layoutHunksOf(before, after);
        const made = hunks.reduceRight(
            (text, { a, b, from, to }) =>
                text.slice(0, from) + after.slice(a, b) + text.slice(to),
            before,
        );
        expect(made).toBe(after);
        for (const { from, to } of hunks) {
            expect(before.slice(from, to)).not.toMatch(/\w/);
        }
    });

    it('finds the layout of a long patch whose every string changes', () => {
        const lines = (quote: string, space: string) =>
            Array.from(
                { length: 3000 },
                (_each, i) => `a${i}:${space}$f(${quote}x${quote},${space}1)`,
            ).join('\n');
        const [before, after] = [lines('"', ''), lines("'", ' ')];
        expect(layoutHunksOf(before, after)).toHaveLength(3000 * 4);
    });

    it('makes the other text of any text, and no more than it must', () => {
        const line = fc.constantFrom('a: 1', 'a: 2.5', '😀 b', ' $f(x, y)', '');
        const lineEnd = fc.constantFrom('\n', '\r\n', '\r');
        const text = fc
            .array(fc.tuple(line, lineEnd))
            .map((lines) => lines.flat().join(''));
        void fc.assert(
            fc.property(text, text, (before, after) => {
                const edits = diffEdits(before, after);
                expect(applyEdits(before, edits).text).toBe(after);
                edits.slice(1).forEach(({ start }, i) => {
                    expect(start).toBeGreaterThan(edits[i].end);
                });
                for (const { end, start, text: added } of edits) {
                    expect(before.slice(start, end)).not.toBe(added);
                }
            }),
        );
    });
});
