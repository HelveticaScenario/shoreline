import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { typeInPatch } from '../typing';
import { Random, seeds } from './random';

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
        if (made!.isReadable) {
            expect(parseShoreline(text).recovered, text).toBe(false);
        }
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
        ['|', "bass: $saw('c2')", "bass: $saw('c2')|"],
        ['a: $f(|_, 2)', '5', 'a: $f(5|, 2)'],
        ['a: $f(|)', '1, .5', 'a: $f(1, .5|)'],
        ['a: [|]', '...b', 'a: [...b|]'],
        ['a: `|`', '${b}', 'a: `${b}|`'],
        ['a: $f(\n  |)', '// hi', 'a: $f(\n  // hi|\n)'],
        ['|', 'const f = (a = 2) => a', 'const f = (a = 2) => a|'],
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

    it.each([
        ['a: $f(1|)', ' // hi', 'a: $f(1 // hi|\n)'],
        ['a: $f(\n  1,|\n  2\n)', ' // hi', 'a: $f(\n  1, // hi|\n  2\n)'],
        ['a: 1|', ' /* x */', 'a: 1 /* x */|'],
        ['a: $f(|1)', '/* x **/ ', 'a: $f(/* x **/ |1)'],
        ['a: 1 /* x */|', '<<<<', 'a: 1 /*|*/'],
        ['a: 1 /*|*/', '<', 'a: 1 |'],
    ])('comments in %s with %s', (start, keys, expected) => {
        expect(press(start, keys)).toBe(expected);
    });

    it.each([
        ['a: |$saw(1).lpf(2)', '(', 'a: (|$saw(1).lpf(2))'],
        ['a: |$saw(1)', '$lpf(', 'a: $lpf(|$saw(1))'],
        ['a: $f(|1, 2)', '[', 'a: $f([|1], 2)'],
        ['a: $f(|c2, 3)', "'", "a: $f('|c2', 3)"],
        ['a: (1 + 2| * 3)', ')', 'a: (1 + 2)| * 3'],
        ['a: 1 + $saw(1)|', '<<<<<<<', 'a: 1 + |_'],
        ["a: $f('c2'|)", '<<<<', 'a: $f(|)'],
    ])('marks in %s with %s', (start, keys, expected) => {
        expect(press(start, keys)).toBe(expected);
    });

    it.each([
        ['a: 1 + |2', '<<', 'a: 1 |2'],
        ['a: 1 + |2', '<<* ', 'a: 1 * |2'],
        ['a: $f(1,| 2)', '<', 'a: $f(1| 2)'],
        ['a: $saw(1).|lpf(2)', '<', 'a: $saw(1)|lpf(2)'],
        ['a: 1|', ' x (y', 'a: 1 x (y|)'],
        ['a: 1|', ']', 'a: 1]|'],
        [
            '|',
            'for (let i = 0; i != 3; i++) { x(i) }',
            'for (let i = 0; i != 3; i++) { x(i) }|',
        ],
    ])('keeps what does not parse in %s with %s', (start, keys, expected) => {
        expect(press(start, keys)).toBe(expected);
    });

    it('completes a statement beside one that does not parse', () => {
        const edit = { from: 11, text: '+', to: 11 };
        expect(typeInPatch('a: 1 x\nb: 2\nc: 3 y', edit)).toMatchObject({
            isReadable: true,
            text: 'a: 1 x\nb: 2+_\nc: 3 y',
        });
    });

    it('loses nothing that is typed', () => {
        for (const seed of seeds(30)) {
            const random = new Random(seed);
            let [text, caret, typed] = ['a: 1\n', 4, ''];
            for (let k = 0; k < 25; k += 1) {
                const key = random.pick('()[]{}\'"`,.:;=+*/?_ $#x1'.split(''));
                const made = typeInPatch(text, {
                    from: caret,
                    text: key,
                    to: caret,
                })!;
                ({ caret, text } = made);
                typed += key;
                let at = 3;
                for (const char of typed) {
                    at = text.indexOf(char, at + 1);
                    expect(at, `seed ${seed}: ${typed} in ${text}`).not.toBe(
                        -1,
                    );
                }
            }
        }
    });

    it('takes any edit to a statement that does not parse', () => {
        const edit = { from: 3, text: ')', to: 3 };
        expect(typeInPatch('a: (', edit)?.text).toBe('a: )(');
    });

    it('refuses a paste that would join what follows', () => {
        const source = 'a: 1\nb: 2\n';
        expect(typeInPatch(source, { from: 0, text: '`x', to: 7 })).toBeNull();
    });
});
