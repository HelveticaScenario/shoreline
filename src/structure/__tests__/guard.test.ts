import { describe, expect, it } from 'vitest';
import { guardEdit, isWhole } from '../guard';
import { parsePatch } from '../parser';
import { PATCHES } from './patches';
import { printPatch } from '../print';
import { keyOf } from '../syntax';

/** What the text and caret are after typing `keys` at the `|` in `start`. */
function type(start: string, keys: string): string {
    let caret = start.indexOf('|');
    let text = start.replace('|', '');
    for (const key of keys) {
        const next = guardEdit(text, { from: caret, text: key, to: caret });
        expect(next, `${key} in ${text}`).not.toBeNull();
        ({ caret, text } = next!);
        expect(isWhole(text), text).toBe(true);
    }
    return `${text.slice(0, caret)}|${text.slice(caret)}`;
}

function erase(source: string): string | undefined {
    const from = source.indexOf('⟦');
    const to = source.indexOf('⟧') - 1;
    const text = source.replace('⟦', '').replace('⟧', '');
    return guardEdit(text, { from, text: '', to })?.text;
}

describe('typing', () => {
    it.each([
        ['|', 'bass: $saw(1', 'bass: $saw(1|)'],
        ['|', "bass: $saw('c2')", "bass: $saw('c2')|"],
        ['a = $f(1|)', ', 2)', 'a = $f(1, 2)|'],
        ['a = $f(|_, 2)', '5', 'a = $f(5|, 2)'],
        ['a = $f(|)', 'x :', 'a = $f(x :|=)'],
        ['a = $f(|)', 'x := 2', 'a = $f(x := 2|)'],
        ['a = $f(|)', '(x, y) => x', 'a = $f((x, y) => x|)'],
        ['|', 'f = (a = 2) => a', 'f = (a = 2) => a|'],
        ['a = [|]', '...b', 'a = [...b|]'],
        ['a = $f(\n  |)', '// hi', 'a = $f(\n  // hi|\n)'],
        ['a = $f(|)', '1, .5', 'a = $f(1, .5|)'],
        ['a = `|`', '${b}', 'a = `${b}|`'],
    ])('%s with %s', (start, keys, expected) => {
        expect(type(start, keys)).toBe(expected);
    });

    it('writes whole patches', () => {
        for (const patch of PATCHES) {
            for (const item of parsePatch(patch).patch.slots.items) {
                const slots = { items: [item] };
                const goal = printPatch({ ...item, kind: 'patch', slots });
                const isCode = item.kind !== 'note' && !item.off;
                if (isCode && !goal.includes('//')) {
                    const typed = type('|', goal.trimEnd()).replace('|', '');
                    expect(keyOf(parsePatch(typed).patch)).toBe(
                        keyOf(parsePatch(goal).patch),
                    );
                }
            }
        }
    });
});

describe('erasing', () => {
    it.each([
        ['a = $f⟦(⟧1)', 'a = $f(1)'],
        ["a = ⟦'⟧b'", "a = 'b'"],
        ['a = $f⟦(1)⟧', 'a = $f'],
        ['a = $f(1⟦, [2⟧])', 'a = $f(1[])'],
        ['⟦/⟧/ a = 1', ' a = 1'],
        ['a = $f(x⟦ := ⟧1)', 'a = $f(x1)'],
        ['a = $f({ b⟦:⟧ [1] })', undefined],
    ])('%s', (source, expected) => {
        expect(erase(source)).toBe(expected);
    });
});
