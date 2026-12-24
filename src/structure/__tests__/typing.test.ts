import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { typeInPatch } from '../typing';

const BEFORE = 'first: $saw(1)\n';
const AFTER = '\nlast: $saw(2)\n';

/** Makes edits between two other tracks, `<` being a backspace. */
function press(start: string, keys: string): string {
    let caret = BEFORE.length + start.indexOf('|');
    let text = BEFORE + start.replace('|', '') + AFTER;
    for (const key of keys) {
        const edit =
            key === '<'
                ? { from: caret - 1, text: '', to: caret }
                : { from: caret, text: key, to: caret };
        const made = typeInPatch(text, edit);
        expect(made, `${key} in ${text}`).not.toBeNull();
        ({ caret, text } = made!);
        expect(parseShoreline(text).recovered, text).toBe(false);
        expect(text.startsWith(BEFORE) && text.endsWith(AFTER)).toBe(true);
    }
    const marked = `${text.slice(0, caret)}|${text.slice(caret)}`;
    return marked.slice(BEFORE.length, -AFTER.length);
}

describe('typing in a patch', () => {
    it.each([
        ['|', 'bass:', 'bass:|_'],
        ['|', 'bass: $saw(1)', 'bass: $saw(1)|'],
        ['|', 'const ', 'const |_ = _'],
        ['|', 'const n = 1', 'const n = 1|'],
        ['|', 'constant: 1', 'constant: 1|'],
        ['|', 'in', 'in|_'],
        ['|', 'intro: 1', 'intro: 1|'],
        ['a: $saw(1)|', '.', 'a: $saw(1).|_'],
        ['a: $saw(1)|', '.lpf(2)', 'a: $saw(1).lpf(2)|'],
        ['a: 1|', ' + ', 'a: 1 + |_'],
        ['a: 1|', ' + 2', 'a: 1 + 2|'],
        ['a: b|', ' ? 1 : 2', 'a: b ? 1 : 2|'],
        ['a: $f(|)', '(x, y) => x', 'a: $f((x, y) => x|)'],
        ['a: $f(|)', '{ b: 1, ...c }', 'a: $f({ b: 1, ...c }|)'],
        ['a: $f(|)', 'n := 2', 'a: $f(n := 2|)'],
        ['|', '// hi', '// hi|'],
        ['a: 1|', ' / 4', 'a: 1 / 4|'],
    ])('%s with %s', (start, keys, expected) => {
        expect(press(start, keys)).toBe(expected);
    });

    it.each([
        ['bass: $|', '<', 'bass: |_'],
        ['bass: |_', '<<', 'bass|'],
        ['a: 1 + |_', '<<', 'a: 1 |'],
        ['a: $saw(1).l|', '<<', 'a: $saw(1)|'],
        ['a: b ? |_ : _', '<<', 'a: b |'],
        ['const |_ = _', '<', 'const|_ = _'],
        ['const |_ = _', '< n', 'const n| = _'],
    ])('erasing in %s with %s', (start, keys, expected) => {
        expect(press(start, keys)).toBe(expected);
    });

    it('takes any edit to a patch that does not parse', () => {
        const edit = { from: 3, text: ')', to: 3 };
        expect(typeInPatch('a: (', edit)?.text).toBe('a: )(');
    });

    it('refuses an edit that would join what follows', () => {
        const source = 'a: 1\nb: 2\n';
        expect(typeInPatch(source, { from: 0, text: '`', to: 7 })).toBeNull();
    });
});
