import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffEdits } from '../textDiff';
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
    ])('turns %j into %j', (before, after, expected) => {
        expect(shown(before, after)).toBe(expected);
    });

    it('makes the other text of any text, and no more than it must', () => {
        const line = fc.constantFrom('a: 1', 'a: 2.5', '😀 b', ' $f(x, y)', '');
        const text = fc.array(line).map((lines) => lines.join('\n'));
        void fc.assert(
            fc.property(text, text, (before, after) => {
                const edits = diffEdits(before, after);
                expect(applyEdits(before, edits).text).toBe(after);
                for (const { end, start, text: added } of edits) {
                    expect(before.slice(start, end)).not.toBe(added);
                }
            }),
        );
    });
});
