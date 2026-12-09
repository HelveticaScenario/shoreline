import { expect, test } from 'vitest';
import {
    NO_NAME,
    NOT_OURS,
    declared,
    refusesRename,
    renamed,
    renames,
    taken,
} from './renameHarness';
import { startClient } from './sharedClient';

startClient();

renames('a variable', [
    [
        'from its declaration',
        'const fo|o = 1\n$saw(foo)',
        'bar',
        'const bar = 1\n$saw(bar)',
    ],
    [
        'from the end of a use',
        'const foo = 1\n$saw(foo|)',
        'bar',
        'const bar = 1\n$saw(bar)',
    ],
    [
        'bound in a line',
        'a: $saw(s|eq := 1).amp(seq)\nb: $sine(seq)',
        'notes',
        'a: $saw(notes := 1).amp(notes)\nb: $sine(notes)',
    ],
    [
        'bound in a line, from a use',
        'a: $saw(seq := 1).amp(seq)\nb: $sine(s|eq)',
        'notes',
        'a: $saw(notes := 1).amp(notes)\nb: $sine(notes)',
    ],
    [
        'that a track reads',
        'const |f = (): Collection => $saw(1).amp(aa)\naa: f()',
        'g',
        'const g = (): Collection => $saw(1).amp(aa)\naa: g()',
    ],
    [
        'to the name a name of another function has',
        'const f = (a|: number) => a\nconst g = (b: number) => b',
        'b',
        'const f = (b: number) => b\nconst g = (b: number) => b',
    ],
    ['to the name it has', 'const fo|o = 1', 'foo', 'const foo = 1'],
    [
        'to a name that the patch reads and does not declare',
        'const se|q = $`c e`\nlead: $saw(seq)\nbass: $sine(notes)',
        'notes',
        'const notes = $`c e`\nlead: $saw(notes)\nbass: $sine(notes)',
    ],
    [
        'to a name that the patch reads and does not declare, in a function',
        'const f = (s|ig: Signal) => $mix([sig, other])',
        'other',
        'const f = (other: Signal) => $mix([other, other])',
    ],
]);

renames('a name that a track has too', [
    [
        'a parameter',
        'kick: $saw(1)\nconst f = (k|ick: number) => $saw(kick)',
        '_tmp',
        'kick: $saw(1)\nconst f = (_tmp: number) => $saw(_tmp)',
    ],
    [
        "a parameter, to another track's name",
        'kick: $saw(1)\nsnare: $saw(2)\nconst f = (k|ick: number) => $saw(kick)',
        'snare',
        'kick: $saw(1)\nsnare: $saw(2)\nconst f = (snare: number) => $saw(snare)',
    ],
    [
        'a member',
        'kick: $saw(1)\nconst o = { k|ick: 1 }\n$saw(o.kick)',
        's_x',
        'kick: $saw(1)\nconst o = { s_x: 1 }\n$saw(o.s_x)',
    ],
    [
        'the track, in a member of its name',
        'kick: $saw(1)\nconst a = { kick: |kick }',
        'x',
        'x: $saw(1)\nconst a = { kick: x }',
    ],
]);

renames('a shorthand property', [
    [
        'from its value',
        'const g| = 1\n$saw(g, { shape: 1 })\nconst o = { g }',
        'h',
        'const h = 1\n$saw(h, { shape: 1 })\nconst o = { g: h }',
    ],
    [
        'from its key',
        'const o = { g|: 1 }\nconst { g } = o\n$saw(g)',
        'h',
        'const o = { h: 1 }\nconst { h: g } = o\n$saw(g)',
    ],
    [
        "that is a module's param",
        'const shape| = 1\n$saw(1, { shape })',
        'x',
        'const x = 1\n$saw(1, { shape: x })',
    ],
    [
        'to the name of the property after it',
        'const x| = 1\nconst o = { x, b: 2 }',
        'b',
        'const b = 1\nconst o = { x: b, b: 2 }',
    ],
    [
        'that every object has',
        'const constructor| = 1\nconst o = { constructor }',
        'x',
        'const x = 1\nconst o = { constructor: x }',
    ],
]);

test('a patch with a broken statement', async () => {
    expect(
        await renamed('const fo|o = 1\n$saw(foo\nb: $sine(foo)', 'bar'),
    ).toBe('const bar = 1\n$saw(bar\nb: $sine(bar)');
});

test('a patch with an error of its own', async () => {
    expect(
        await renamed('type A| = { n: number }\nconst a: A = { m: 1 }', 'B'),
    ).toBe('type B = { n: number }\nconst a: B = { m: 1 }');
});

test.each([
    [
        'a variable',
        'const alpha| = 1\nlead: $saw(zeddy)\nkick: $saw(alpha)',
        'zed',
        'const zed = 1\nlead: $saw(zeddy)\nkick: $saw(zed)',
    ],
    [
        'a property',
        'const o = { foo|: 1 }\no.fob\no.foo',
        'fobx',
        'const o = { fobx: 1 }\no.fob\no.fobx',
    ],
    [
        'a key',
        'let o: { foo|?: number }\no = { fob: 1 }\no.foo',
        'fobx',
        'let o: { fobx?: number }\no = { fob: 1 }\no.fobx',
    ],
    [
        'a type in a namespace',
        'namespace N { export type A| = 1 }\nlet a: N.Vale',
        'Vales',
        'namespace N { export type Vales = 1 }\nlet a: N.Vale',
    ],
])(
    '%s to a name that a misspelt one is like',
    async (_name, marked, newName, expected) => {
        expect(await renamed(marked, newName)).toBe(expected);
    },
);

const NOT_A_NAME =
    'is not a name. A name is one word that does not start with a digit';
const OWN_WORD = "cannot be used here: it is a word of JavaScript's own";
const KEPT =
    'cannot be used here: Shoreline keeps names that start this way for itself';

refusesRename('what is not a name', [
    ['two words', 'const x| = 1', '1 bad', `1 bad ${NOT_A_NAME}`],
    ['a digit first', 'const x| = 1', '1x', `1x ${NOT_A_NAME}`],
    ['nothing', 'const x| = 1', '', ` ${NOT_A_NAME}`],
    [
        'two words, of a bound name',
        'a: $saw(x| := 1)',
        'a b',
        `a b ${NOT_A_NAME}`,
    ],
    [
        'a keyword',
        'const x| = 1',
        'class',
        "class cannot be used here: Unexpected keyword 'class'",
    ],
    ['let', 'const x| = 1', 'let', `let ${OWN_WORD}`],
    ['eval', 'const x| = 1', 'eval', `eval ${OWN_WORD}`],
    [
        'arguments',
        'const f = (x|: number) => x',
        'arguments',
        `arguments ${OWN_WORD}`,
    ],
    [
        'a generated name',
        'const x| = 1\na: $saw(x)',
        '__sl_t0',
        `__sl_t0 ${KEPT}`,
    ],
    ['a generated type', 'type A| = 1', '__SlTap', `__SlTap ${KEPT}`],
]);

refusesRename('a name that is taken', [
    ['by a variable', 'const x| = 1\nconst y = 2', 'y', taken('y')],
    ['by a track', 'const x| = 1\nkick: $saw(1)', 'kick', declared('kick')],
    [
        'by a track, for a bound name',
        'a: $saw(x| := 1)\nkick: $saw(2)',
        'kick',
        declared('kick'),
    ],
    ['by a bound name', 'const x| = 1\na: $saw(seq := 2)', 'seq', taken('seq')],
    [
        'by a variable, for a bound name',
        'a: $saw(x| := 1)\nconst y = 2',
        'y',
        taken('y'),
    ],
    [
        'by a bound name of the same line',
        'a: $saw(x| := 1).amp(y := 2)',
        'y',
        taken('y'),
    ],
    [
        'by another parameter',
        'const f = (a|: number, b: number) => a',
        'b',
        taken('b'),
    ],
    [
        'by a parameter where it is read',
        'const a| = 1\nconst f = (b: number) => a + b',
        'b',
        taken('b'),
    ],
    [
        'by a variable that is read where it is',
        'const a = 1\nconst f = (b|: number) => a + b',
        'a',
        taken('a'),
    ],
    [
        'by a module that is called where it is',
        'const f = (x|: number) => $saw(x)',
        '$saw',
        taken('$saw'),
    ],
    [
        'by a global that is read where it is',
        'const f = (x|: number) => Math.max(x, 1)',
        'Math',
        taken('Math'),
    ],
    [
        'by a module',
        'const x| = 1',
        '$saw',
        '$saw is already taken by a global',
    ],
    [
        'by a global, for a bound name',
        'a: $saw(x| := 1)',
        'Map',
        'Map is already taken by a global',
    ],
]);

refusesRename('a name that is not of the patch', [
    ['a module', 'kick: $s|aw(220)', 'lead', NOT_OURS],
    ["JavaScript's", 'Math.m|ax(1)', 'lead', NOT_OURS],
    ['unknown', 'no|thing(1)', 'lead', NO_NAME],
]);
