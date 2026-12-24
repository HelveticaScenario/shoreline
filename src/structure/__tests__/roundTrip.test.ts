import { describe, expect, it } from 'vitest';
import { parsePatch } from '../parser';
import { printPatch } from '../print';
import { keyOf } from '../syntax';

const print = (source: string) => printPatch(parsePatch(source).patch);

describe('reading and writing', () => {
    it.each([
        [
            'const notes = $`c e`\nlead: $saw(notes)',
            'notes = $`c e`\nlead: $saw(notes)\n',
        ],
        ['let a = 1\n// a = 2\n', 'a = 1\n// a = 2\n'],
        ['a = 1\n// see below\nb = 2', 'a = 1\n// see below\nb = 2\n'],
        [
            'const voice = (n, o = 4) => { const x = $saw(n); return x.amp(o) }',
            'voice(n, o = 4) = {\n  x = $saw(n)\n  x.amp(o)\n}\n',
        ],
        [
            'bass: $saw(1)\n // .lpf(2)\n .gain(3)',
            'bass: $saw(1)\n  // .lpf(2)\n  .gain(3)\n',
        ],
        ['kick: $sine(', 'kick: $sine()\n'],
        ['kick: $sine(1).', 'kick: $sine(1)._\n'],
        ['a = (1 + 2) * -3', 'a = (1 + 2) * -3\n'],
        ['a = $x({ a: a, b: [1, , 2] })', 'a = $x({ a, b: [1, _, 2] })\n'],
        ['key = `a${octave}(dorian)`', 'key = `a${octave}(dorian)`\n'],
    ])('writes %j as %j', (source, expected) => {
        const text = print(source);
        expect(text).toBe(expected);
        expect(print(text)).toBe(text);
        expect(keyOf(parsePatch(text).patch)).toBe(
            keyOf(parsePatch(source).patch),
        );
    });
});
