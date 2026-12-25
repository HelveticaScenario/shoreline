import { expect, test } from 'vitest';
import { answerWork } from './answerWork';
import { inlines, openInline, refuses } from './inlineHarness';
import { applyCodeAction } from './lspTestHarness';
import { client, startClient } from './sharedClient';

startClient();

inlines('puts the value at each use', [
    [
        'from the declaration',
        'const |freq = 220\nkick: $saw(freq * 2)\n',
        'kick: $saw(220 * 2)\n',
    ],
    [
        'from the end of the name',
        'const freq| = 220\nkick: $saw(freq * 2)\n',
        'kick: $saw(220 * 2)\n',
    ],
    [
        'from a use',
        'const freq = 220\nkick: $saw(|freq * 2)\n',
        'kick: $saw(220 * 2)\n',
    ],
    [
        'in a function',
        'function f() {\n    const |g = 2\n    return g * g\n}\n',
        'function f() {\n    return 2 * 2\n}\n',
    ],
    [
        'in a track, a template and a chain',
        'const |n = 2\na: $saw(n)\nconsole.log(`${n}`)\nb: $sine(n).amp(n)\n',
        'a: $saw(2)\nconsole.log(`${2}`)\nb: $sine(2).amp(2)\n',
    ],
    [
        'past a := value that expects a type',
        "const |v = $noise(n := 'pink')\na: $mix([$keyframes([0, 5], p := { playhead: 1 }), v])\n",
        "a: $mix([\n  $keyframes([0, 5], p := { playhead: 1 }),\n  $noise(n := 'pink'),\n])\n",
    ],
    [
        'of a module used once',
        "const |lfo = $sine('1hz')\nkick: $saw('c2').amp(lfo)\n",
        "kick: $saw('c2').amp($sine('1hz'))\n",
    ],
    [
        'of an output used twice',
        'const seq = $cycle($`c2 e2`)\nconst |g = seq._gate\na: $adsr(g)\nb: $adsr(g)\n',
        'const seq = $cycle($`c2 e2`)\na: $adsr(seq._gate)\nb: $adsr(seq._gate)\n',
    ],
    [
        'of a function',
        'const |f = (x) => x * 2\nconst a = [f(2), f(3)]\nconsole.log(a)\n',
        'const a = [((x) => x * 2)(2), ((x) => x * 2)(3)]\nconsole.log(a)\n',
    ],
    [
        'of a loop value',
        'for (let i = 0; i < 3; i++) {\n    const |f = i * 100\n    console.log(f, f)\n}\n',
        'for (let i = 0; i < 3; i++) {\n    console.log(i * 100, i * 100)\n}\n',
    ],
    [
        'of arithmetic on pure functions',
        'const |r = Math.pow(2, 7 / 12)\nconsole.log(r, r)\n',
        'console.log(Math.pow(2, 7 / 12), Math.pow(2, 7 / 12))\n',
    ],
    [
        'of a list that modules read',
        "const |notes = ['c2', 'e2']\na: $saw(notes)\nb: $saw(notes[0])\n",
        "a: $saw(['c2', 'e2'])\nb: $saw(['c2', 'e2'][0])\n",
    ],
]);

inlines('picks the variable the name means', [
    [
        'the outer of two',
        'const a = 1\nconsole.log(|a)\nfunction f() {\n    const a = 2\n    return a\n}\n',
        'console.log(1)\nfunction f() {\n    const a = 2\n    return a\n}\n',
    ],
    [
        'the inner of two',
        'const a = 1\nconsole.log(a)\nfunction f() {\n    const a = 2\n    return |a\n}\n',
        'const a = 1\nconsole.log(a)\nfunction f() {\n    return 2\n}\n',
    ],
    [
        'a declaration with a namesake in a block',
        'const |f = 220\n{\n    const f = 3\n    console.log(f)\n}\nkick: $saw(f)\n',
        '{\n    const f = 3\n    console.log(f)\n}\nkick: $saw(220)\n',
    ],
]);

refuses('names that are not variables with a value', [
    ['a parameter', 'const a = 1\nconst g = (a) => |a + 1\n$saw(a)\n'],
    ['a method', 'const amp = 2\nkick: $saw(amp).|amp(3)\n'],
    ['a member', 'const f = 1\nconst o = { f: 2 }\nconsole.log(o.|f, f)\n'],
    ['an object key', 'const f = 1\nconsole.log({ |f: 2 }, f)\n'],
    ['a track', 'kick: $saw(1)\nbass: |kick.amp(1)\n'],
    ['a track label', 'const a = 1\n|kick: $saw(a)\n'],
    ['a function', 'function f() {\n    return 1\n}\nconsole.log(|f())\n'],
    ['a := name', 'kick: $saw(f := 220).amp(|f)\n'],
    ['a destructured name', 'const { |a } = { a: 1 }\nconsole.log(a)\n'],
    ['a loop name', 'for (const |a of [1]) console.log(a)\n'],
    ['a counter', 'for (let |i = 0; i < 2; ) console.log(i)\n'],
    ['a name with no value', 'let |a\nconsole.log(a)\n'],
    ['a name that is never read', 'const |a = 1\n'],
    ['a caught error', 'try {\n} catch (e) {\n    console.log(|e)\n}\n'],
]);

inlines('adds parentheses where the value needs them', [
    [
        'an assignment',
        'let q = 1\nconst |a = (q = 5)\nconsole.log(a * 2)\n',
        'let q = 1\nconsole.log((q = 5) * 2)\n',
    ],
    ['a comma', 'const |a = (1, 2)\nconsole.log(a)\n', 'console.log((1, 2))\n'],
    [
        'await',
        'async function f(p) {\n    const |a = await p\n    return a.foo\n}\n',
        'async function f(p) {\n    return (await p).foo\n}\n',
    ],
    [
        'yield',
        'function* f() {\n    const |a = yield 1\n    return a + 1\n}\n',
        'function* f() {\n  return (yield 1) + 1\n}\n',
    ],
    [
        'new without arguments',
        'class K {\n    m() {}\n}\nconst |a = new K\na.m()\n',
        'class K {\n    m() {}\n}\nnew K().m()\n',
    ],
    [
        'a call that new is given',
        'class A {}\nconst g = () => A\nconst |K = g()\nconsole.log(new K())\n',
        'class A {}\nconst g = () => A\nconsole.log(new (g())())\n',
    ],
    [
        'a cast',
        'const |s = 1 as any\nconsole.log(s.foo)\n',
        'console.log((1 as any).foo)\n',
    ],
    [
        'an assertion before',
        'const |s = <any>1\nconsole.log(s.foo)\n',
        'console.log((<any>1).foo)\n',
    ],
    [
        'a sum in a product',
        'const |a = 1 + 2\nconsole.log(a * 3, a)\n',
        'console.log((1 + 2) * 3, 1 + 2)\n',
    ],
    [
        'a negative number',
        'const |a = -2\nconsole.log(a ** 2, 1 - a, a)\n',
        'console.log((-2) ** 2, 1 - -2, -2)\n',
    ],
    [
        'a number before a dot',
        'const |f = 2\nconsole.log(f.toFixed(1))\n',
        'console.log((2).toFixed(1))\n',
    ],
    [
        'a choice',
        'const x = 1\nconst |a = x ? 1 : 2\nconsole.log(a + 1, a)\n',
        'const x = 1\nconsole.log((x ? 1 : 2) + 1, x ? 1 : 2)\n',
    ],
    [
        'an object at the start of an arrow',
        'const |n = { a: 1 }.a\nconst f = () => n\nconsole.log(f())\n',
        'const f = () => ({ a: 1 }).a\nconsole.log(f())\n',
    ],
    [
        'an optional chain',
        'const o: any = { a: { b: 1 } }\nconst |a = o?.a\nconsole.log(a.b)\n',
        'const o: any = { a: { b: 1 } }\nconsole.log((o?.a).b)\n',
    ],
]);

inlines('keeps statements apart', [
    [
        'a list after a call',
        "const |list = ['c2', 'e2']\n$setTempo(120)\nlist.forEach((n) => console.log(n))\n",
        "$setTempo(120)\n;['c2', 'e2'].forEach((n) => console.log(n))\n",
    ],
    [
        'a function after a call',
        'const |f = (x) => x\nconsole.log(1)\nf(2)\n',
        'console.log(1)\n;((x) => x)(2)\n',
    ],
    [
        'a template after a call',
        'const |s = `a`\nconsole.log(1)\ns.trim()\n',
        'console.log(1)\n;`a`.trim()\n',
    ],
    [
        'a list after a semicolon',
        "const |list = ['c2'];\n$setTempo(120);\nlist.map(String);\n",
        "$setTempo(120);\n;['c2'].map(String)\n",
    ],
    [
        'statements on both sides of the declaration',
        'console.log(1)\nconst |a = 2;\n[1, 2].map(String)\nconsole.log(a)\n',
        'console.log(1)\n;[1, 2].map(String)\nconsole.log(2)\n',
    ],
]);

inlines('writes the key of a shorthand property', [
    [
        'with a name',
        "const lfo = $sine('1hz')\nconst |detune = lfo\nkick: $supersaw('c2', { detune })\n",
        "const lfo = $sine('1hz')\nkick: $supersaw('c2', { detune: lfo })\n",
    ],
    [
        'with a literal',
        "const detune = 3\nkick: $supersaw('c2', { |detune })\n",
        "kick: $supersaw('c2', { detune: 3 })\n",
    ],
    [
        'with a call',
        "const |detune = $sine('1hz')\nkick: $supersaw('c2', { detune })\n",
        "kick: $supersaw('c2', { detune: $sine('1hz') })\n",
    ],
    [
        'with a comma',
        "const |detune = (1, 2)\nkick: $supersaw('c2', { detune })\n",
        "kick: $supersaw('c2', { detune: (1, 2) })\n",
    ],
]);

refuses('values with := whose name is needed elsewhere', [
    [
        'two uses',
        "const |s = $sine(q := '3hz')\nkick: $saw('c2').amp(s).amp(s)\n",
    ],
    [
        'a name read before',
        "const |s = $sine(q := '3hz')\nkick: $saw(q).amp(s)\n",
    ],
    [
        'a name read outside the block',
        "const |s = $sine(q := '3hz')\nif (true) {\n    $saw('c2').amp(s)\n}\nbass: $sine(q)\n",
    ],
    ['a := target', 'const |f = 220\nkick: $saw(f := 3)\n'],
]);

inlines('moves := with its value', [
    [
        'a name read after',
        "const |s = $sine(q := '3hz')\nkick: $saw('c2').amp(s)\nbass: $sine(q)\n",
        "kick: $saw('c2').amp($sine(q := '3hz'))\nbass: $sine(q)\n",
    ],
    [
        'a value that reads a name',
        'kick: $saw(f := 220)\nconst |g = f * 2\nbass: $saw(g)\n',
        'kick: $saw(f := 220)\nbass: $saw(f * 2)\n',
    ],
]);

inlines('keeps comments', [
    [
        'at a use',
        'const |f = 220\nkick: $saw(/* c */ f)\n',
        'kick: $saw(/* c */ 220)\n',
    ],
    [
        'on the line before a use',
        'const |f = 220\nkick: $saw(\n    // pitch\n    f,\n)\n',
        'kick: $saw(\n  // pitch\n  220,\n)\n',
    ],
    [
        'above the declaration',
        '// The pitch.\nconst |f = 220\nkick: $saw(f)\n',
        '// The pitch.\nkick: $saw(220)\n',
    ],
    [
        'after the declaration',
        'const a = 2\nconst |f: number = 220 // c\nkick: $saw(f, a)\n',
        'const a = 2\n// c\nkick: $saw(220, a)\n',
    ],
    [
        'in the value',
        'const |f = 220 /* a3 */ * 2\nkick: $saw(f)\n',
        'kick: $saw(220 /* a3 */ * 2)\n',
    ],
]);

refuses('declarations with a comment inside', [
    ['before the value', 'const |f = /* a3 */ 220\nkick: $saw(f)\n'],
    ['in the list', 'const |f = 220, /* b */ g = 2\nkick: $saw(f, g)\n'],
]);

inlines('inlines common shapes', [
    [
        'an arrow with a := name of its own',
        'const |f = (x) => $saw(q := x).amp(q)\na: f(1)\nb: f(2)\n',
        'a: ((x) => $saw(q := x).amp(q))(1)\nb: ((x) => $saw(q := x).amp(q))(2)\n',
    ],
    [
        'a written type',
        'const |a: number[] = []\nconsole.log(a)\n',
        'console.log([])\n',
    ],
    [
        'a written type, from a use',
        'const f: number = 220\nkick: $saw(|f)\n',
        'kick: $saw(220)\n',
    ],
    ['a let', 'let |a = 1\nconsole.log(a)\n', 'console.log(1)\n'],
    [
        'the first of a list',
        'const |a = 1, b = a + 1\nconsole.log(a, b)\n',
        'const b = 1 + 1\nconsole.log(1, b)\n',
    ],
    [
        'the last of a list',
        'const a = 1, |b = 2\nconsole.log(a, b)\n',
        'const a = 1\nconsole.log(a, 2)\n',
    ],
    [
        'two statements on one line',
        'const |a = 1; kick: $saw(a)\n',
        'kick: $saw(1)\n',
    ],
    [
        'a function declared before',
        'const f = () => a\nconst |a = 2\nconsole.log(f())\n',
        'const f = () => 2\nconsole.log(f())\n',
    ],
]);

inlines('leaves the rest of the patch as it is', [
    [
        'its layout',
        'const   messy = [1,2,   3]\n\n\nconst |f = 220\n\ns_lead:  $saw( messy )\nkick: $saw( f )\n',
        'const   messy = [1,2,   3]\n\n\ns_lead:  $saw( messy )\nkick: $saw(220)\n',
    ],
    [
        'line breaks of Windows',
        'const a = 1\r\n\r\nconst |f = 220\r\n\r\nkick: $saw(f, a)\r\n',
        'const a = 1\r\n\r\nkick: $saw(220, a)\r\n',
    ],
]);

test('ten times the uses ask tsc the same and read ten times the text', async () => {
    const tracks = (count: number, value: string, factor: string) =>
        Array.from(
            { length: count },
            (_, i) => `t${i}: $saw(${factor} * 2).amp(${value})\n`,
        ).join('');
    const inlining = async (count: number) => {
        const { ask, uri } = openInline(
            `const |freq = 1 + 2\n${tracks(count, 'freq', 'freq')}`,
        );
        const work = await answerWork(client, uri, ask);
        const { text } = await applyCodeAction(client, uri, work.answer[0]);
        expect(text).toBe(`${tracks(count, '1 + 2', '(1 + 2)')}const z = 1\n`);
        return work;
    };
    const few = await inlining(30);
    const many = await inlining(300);
    expect(many.questions).toBe(few.questions);
    expect(many.tokens).toBeLessThanOrEqual(11 * few.tokens);
});
