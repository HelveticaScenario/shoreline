import { expect, test } from 'vitest';
import { literalTexts, runPatch } from './runPatch';

// V8 counts a line at U+2028 and U+2029, and the editor does not.
const HEADS: [string, string][] = [
    ['a comment', '// a '],
    ['a block comment', '/* a b c */ '],
    ['a string', 'const s = "a b c"; '],
];

test.each(HEADS)('a control is placed after %s', (_where, head) => {
    const source = `${head}\nkick: $sine($slider('freq', 1, 0, 5))`;
    const { sliders } = runPatch(source);
    const column = source.split('\n')[1].indexOf('$slider') + 1;
    expect(sliders.map((s) => s.sourceLocation)).toMatchObject([
        { column, line: 2 },
    ]);
});

test.each(HEADS)('a pattern is found after %s', (_where, head) => {
    expect(literalTexts(`${head}\nkick: $sine($('c e'))`)).toEqual({
        'kick/$cycle-1': { pattern: "'c e'" },
    });
});

test.each(HEADS)('an error names its line after %s', (_where, head) => {
    expect(() => runPatch(`${head}\nkick: $sine(3.5)\nnope()`)).toThrow(
        'nope is not defined (line 3)',
    );
});
