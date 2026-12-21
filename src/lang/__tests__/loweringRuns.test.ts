import { describe, expect, test } from 'vitest';
import type { TrackLabel } from '@shoreline/lang';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import { lower, run } from './loweringRunner';

/** A track that ran with `label` and `value`. */
const track = (name: string, label: Partial<TrackLabel>, value: unknown) => [
    expect.objectContaining({
        channel: 0,
        group: null,
        mono: false,
        name,
        state: { mute: false, solo: false },
        ...label,
    }),
    value,
];

/** What `source` logs, with each track's label for its index. */
function runTracks(source: string): unknown[] {
    const { code, trackCallSpans } = lower(source);
    return run(transpile(code).outputText).map((entry) =>
        Array.isArray(entry)
            ? [trackCallSpans[entry[0]].label, ...entry.slice(1)]
            : entry,
    );
}

const fail = () => {
    throw new Error('this branch must not run');
};

describe('a lowered patch runs with the values it means', () => {
    test.each<[string, string, unknown[]]>([
        ['a statement', 'log(a := 2, a + 1)', [2, 3]],
        [
            'text that is not code',
            "log('a := b', `x ${1} := y`, /a:=b/.source) /* a := b */",
            ['a := b', 'x 1 := y', 'a:=b'],
        ],
        ['a later statement', '{ log(a := 2)\nlog(a) }', [2, 2]],
        ['a typed name', 'log(a: number := 2, a)', [2, 2]],
        ['a generic type', 'log((a: Array<number> := [2])[0], a[0])', [2, 2]],
        ['one inside another', 'log(a := (b := 1) + 1, b)', [2, 1]],
        ['one after another', 'log(a := 1, b := a + 1, a + b)', [1, 2, 3]],
        ['a comma value', 'log(a := (1, 2), a)', [2, 2]],
        ['a value in parentheses', 'log(a := (1 + 1) * 2, a)', [4, 4]],
        ['a name in parentheses', 'log(((a) := 1), a)', [1, 1]],
        ['an arrow value', 'log((f := (n: number) => n + 1)(1), f(2))', [2, 3]],
        ['a template', 'log(`${a := 1}-${a + 1}`)', ['1-2']],
        ['an object value', 'log({ x: a := 1, y: a }.y)', [1]],
        ['an array', 'log([a := 1, a + 1].join())', ['1,2']],
        ['a computed key', 'log({ [k := "x"]: 1 }.x, k)', [1, 'x']],
        ['a spread', 'log(...(a := [1, 2]), a.length)', [1, 2, 2]],
        ['a tag', 'log(((s: any) => s[0])`${a := 1}`, a)', ['', 1]],
        ['a declaration', '{ const x = (a := 1) + 1\nlog(x, a) }', [2, 1]],
        [
            'a pattern default',
            '{ const { x = (a := 1) } = {} as any\nlog(a) }',
            [1],
        ],
        ['the start of a statement', '(a := 1) && log(a)', [1]],
        ['a block', '{ log(a := 1) }\nlog(typeof a)', [1, 'undefined']],
        [
            'a loop body',
            'for (const n of [1, 2]) {\n    log(v := n, v)\n}',
            [1, 1, 2, 2],
        ],
        [
            'a loop closure',
            'const fs = []\nfor (const n of [1, 2]) fs.push(() => v := n)\nlog(fs.map((f) => f()).join())',
            ['1,2'],
        ],
        [
            'a function body',
            'function f(n: number) {\n    return [v := n, v]\n}\nlog(...f(3))',
            [3, 3],
        ],
        [
            'a method body',
            'class C { m() { return [v := 4, v] } }\nlog(...new C().m())',
            [4, 4],
        ],
        ['a static block', 'class C { static { log(v := 5, v) } }', [5, 5]],
        [
            'an if without braces',
            'if (true) log(a := 1)\nelse log(a := 2)\nlog(typeof a)',
            [1, 'undefined'],
        ],
        ['an else without braces', 'if (false) log(1)\nelse log(a := 2)', [2]],
        [
            'an if without braces, with semicolons',
            'if (true) log(a := 1); else log(a := 2);',
            [1],
        ],
        ['an else if', 'if (false) log(1)\nelse if (a := 2) log(a)', [2]],
        [
            'an if condition',
            'if (a := 2) log(a)\nlog(typeof a)',
            [2, 'undefined'],
        ],
        ['a for start', 'for (let i = (n := 2); i > 0; i--) log(n)', [2, 2]],
        ['a for-of value', 'for (const x of (a := [1])) log(a.length)', [1]],
        ['a for without braces', 'for (const n of [1, 2]) log(v := n)', [1, 2]],
        [
            'a while without braces',
            'let i = 0\nwhile (i < 2) log(v := i++)',
            [0, 1],
        ],
        [
            'a do without braces',
            'let i = 0\ndo log(v := i++); while (i < 2)',
            [0, 1],
        ],
        ['a switch value', 'switch (a := 1) { case 1: log(a) }', [1]],
        [
            'a switch case',
            'switch (1) { case 1: log(a := 1); case 2: log(a) }',
            [1, 1],
        ],
        [
            'a try',
            'try { log(a := 1); throw 0 } catch { log(a := 2) } finally { log(a := 3) }',
            [1, 2, 3],
        ],
        ['an arrow body', 'const f = (n) => log(v := n, v)\nf(1)', [1, 1]],
        ['an arrow body in parentheses', 'log(((s) => (y := s + 1))(1))', [2]],
        [
            'an arrow body over lines',
            'log(((s) => (\n    // twice\n    (y := s + 1) * y\n))(1))',
            [4],
        ],
        [
            'an arrow that returns an object',
            'log(((n) => ({ x: (a := n), y: a }))(3).y)',
            [3],
        ],
        [
            'an arrow that returns two values',
            'log((() => (a := 5, a + 1))())',
            [6],
        ],
        [
            'an arrow that returns an arrow',
            'log((() => (() => (a := 5)))()())',
            [5],
        ],
        [
            'an arrow after a binding',
            'log((f := (n) => v := n)(1), f(2))',
            [1, 2],
        ],
        [
            'an async arrow',
            'const f = async () => (a := await 1)\nlog(typeof f().then)',
            ['function'],
        ],
        ['a typed arrow', 'log(((n: number): number => (a := n))(2))', [2]],
        [
            'a class heritage',
            '{ class A { x = 1 }\nclass B extends (K := A) {}\nlog(new B().x, K === A) }',
            [1, true],
        ],
        [
            'this in a branch',
            'class A { x = 1; m() { return true && (a := this.x) } }\nlog(new A().m())',
            [1],
        ],
        [
            'a namespace',
            'namespace N { export const q = (w := 2) + w }\nlog(N.q, typeof w)',
            [4, 'undefined'],
        ],
        [
            'an enum',
            '{ enum E { A = (x := 3), B = x + 1 }\nlog(E.A, E.B, x) }',
            [3, 4, 3],
        ],
        [
            'an import alias',
            'namespace N { export const q = 3 }\nimport z = N.q\nlog(z)',
            [3],
        ],
        [
            'a parameter property',
            'class P { constructor(public f: number) {} }\nlog(new P(a := 3).f, a)',
            [3, 3],
        ],
    ])('%s', (_name, source, expected) => {
        const { code } = lower(source);
        expect(run(transpile(code).outputText)).toEqual(expected);
    });

    // `typeof` gives 'undefined' for a name that is not in scope.
    test.each<[string, string, unknown[]]>([
        ['? taken', 'log(true ? [x := 1, x][1] : fail(), typeof x)', [1]],
        ['? not taken', 'log(false ? fail(x := 1) : 2, typeof x)', [2]],
        [': taken', 'log(false ? fail() : (x := 1), typeof x)', [1]],
        ['two values', 'log(true ? (x := 1, x + 1) : 0, typeof x)', [2]],
        ['&& taken', 'log(true && (x := 1), typeof x)', [1]],
        ['&& not taken', 'log(false && fail(x := 1), typeof x)', [false]],
        ['|| taken', 'log(false || (x := 1), typeof x)', [1]],
        ['|| not taken', 'log(true || fail(x := 1), typeof x)', [true]],
        ['?? taken', 'log(null ?? (x := 1), typeof x)', [1]],
        ['?? not taken', 'log(0 ?? fail(x := 1), typeof x)', [0]],
        ['||= taken', 'let z = 0\nlog(z ||= (x := 1), typeof x)', [1]],
        ['||= not taken', 'let z = 2\nlog(z ||= fail(x := 1), typeof x)', [2]],
        ['&&= taken', 'let z = 2\nlog(z &&= (x := 1), typeof x)', [1]],
        ['&&= not taken', 'let z = 0\nlog(z &&= fail(x := 1), typeof x)', [0]],
        ['??= taken', 'let z = null\nlog(z ??= (x := 1), typeof x)', [1]],
        ['?.b() taken', 'log(o?.id(x := 1), typeof x)', [1]],
        ['?.b() not taken', 'log(n?.id(fail(x := 1)) ?? 2, typeof x)', [2]],
        ['?.a.b() taken', 'log(o?.o.id(x := 1), typeof x)', [1]],
        ['?.a.b() not taken', 'log(n?.a.id(x := 1) ?? 2, typeof x)', [2]],
        ['?.a!.b() taken', 'log(o?.o!.id(x := 1), typeof x)', [1]],
        ['?.() taken', 'log(id?.(x := 1), typeof x)', [1]],
        ['?.() not taken', 'log(n?.(x := 1) ?? 2, typeof x)', [2]],
        ['?.[] taken', 'log(o?.[x := "two"], typeof x)', [2]],
        ['?.a[] not taken', 'log(n?.a[fail(x := 1)] ?? 2, typeof x)', [2]],
        ['?.b(...x)', 'log(o?.id(...(x := [1])), typeof x)', [1]],
        ['?.b(y, y)', 'log(o?.id((x := 1) + (y := 2)), typeof x)', [3]],
    ])('a name in a branch stays there: %s', (_name, source, values) => {
        const helpers = {
            fail,
            id: (v: unknown) => v,
            n: null,
            o: { id: (v: unknown) => v, o: { id: (v: unknown) => v }, two: 2 },
        };
        const { code } = lower(source);
        const expected = [...values, 'undefined'];
        expect(run(transpile(code).outputText, helpers)).toEqual(expected);
    });

    test.each<[string, string, unknown[]]>([
        [
            'a branch name can share a name outside it',
            'const a = 3\no?.id(a := 1)\nlog(a)',
            [3],
        ],
        [
            'what comes before the ?. is not in the branch',
            '{ id(x := 1)?.toFixed()\nlog(x) }',
            [1],
        ],
        [
            'parentheses end an optional chain',
            '{ (o?.id)(x := 1)\nlog(x) }',
            [1],
        ],
        ['a condition is not a branch', '{ (x := 1) ? 2 : 3\nlog(x) }', [1]],
        ['a left side is not a branch', '{ (x := 0) || 3\nlog(x) }', [0]],
        ['= is not a branch', '{ let z = 0\nz = (x := 2)\nlog(x) }', [2]],
    ])('%s', (_name, source, expected) => {
        const helpers = {
            id: (v: unknown) => v,
            o: { id: (v: unknown) => v },
        };
        const { outputText } = transpile(lower(source).code);
        expect(run(outputText, helpers)).toEqual(expected);
    });
});

describe('top-level declarations keep the meaning JavaScript gives them', () => {
    test.each<[string, string, unknown[]]>([
        [
            'a function in an `if` shares the `var` it changes',
            'if (true) { var n = 0; var inc = () => { n++ } }\ninc(); inc()\nlog(n)',
            [2],
        ],
        [
            'a function in a loop sees a later write to its `var`',
            'for (const x of [1]) { var get = () => cur; var cur = x }\ncur = 9\nlog(get())',
            [9],
        ],
        [
            'a `var` read above its line',
            'log(typeof v)\nvar v = 1',
            ['undefined'],
        ],
        ['a `var` declared twice', 'var v = 1\nvar v = 2\nlog(v)', [2]],
        [
            'a class and a namespace',
            'class C { v = 2 }\nnamespace C { export const x = 5 }\nlog(new C().v, C.x)',
            [2, 5],
        ],
        [
            'a function and a namespace',
            'function f() { return 1 }\nnamespace f { export const x = 5 }\nlog(f(), f.x)',
            [1, 5],
        ],
        [
            'a function and a `var`',
            'function f() { return 1 }\nvar f = (() => 2) as any\nlog(f())',
            [2],
        ],
        [
            'an enum in two parts',
            'enum E { A = 1 }\nenum E { B = 2 }\nlog(E.A, E.B, E[2])',
            [1, 2, 'B'],
        ],
        [
            'an alias of an enum',
            'enum E { A = 1 }\nimport F = E\nlog(F.A)',
            [1],
        ],
        [
            'an alias of an alias',
            'namespace A.B { export const c = 3 }\nimport B = A.B\nimport c = B.c\nlog(c)',
            [3],
        ],
        [
            'an alias of a type',
            'namespace N { export type T = number }\nimport T = N.T\nconst x: T = 1\nlog(x)',
            [1],
        ],
        [
            'several names in one declaration',
            'let a = 1, b: number, { c = a + 1, ...rest } = { d: 4 } as any\nb = 3\nlog(a, b, c, rest.d)',
            [1, 3, 2, 4],
        ],
        [
            'a line that could go on from a declaration',
            'let a = 1\ntype T = 1\n;[a] = [2]\nlog(a)',
            [2],
        ],
    ])('%s', (_name, source, expected) => {
        const { code } = lower(source);
        expect(run(transpile(code).outputText)).toEqual(expected);
    });

    test.each([
        ['a name', 'const x = 1\nx = 2'],
        ['a destructured name', 'const { x } = { x: 1 }\nx = 2'],
        [
            'a function',
            'const f = () => 1\nconst g = () => { f = () => 2 }\ng()',
        ],
    ])('assigning to a `const` throws: %s', (_name, source) => {
        const js = transpile(lower(source).code).outputText;
        expect(() => run(js)).toThrow('Assignment to constant variable');
    });
});

describe('a lowered track runs as its label says', () => {
    test.each<[string, string, unknown[]]>([
        ['a plain label', 'kick: 1', [track('kick', {}, 1)]],
        [
            'mute',
            '_kick: 1',
            [track('kick', { state: { mute: true, solo: false } }, 1)],
        ],
        [
            'solo',
            'S_kick: 1',
            [track('kick', { state: { mute: false, solo: true } }, 1)],
        ],
        [
            'both',
            'S__kick: 1',
            [track('kick', { state: { mute: true, solo: true } }, 1)],
        ],
        ['a pair', 'kick$2: 1', [track('kick', { channel: 2 }, 1)]],
        [
            'one channel',
            'kick$3m: 1',
            [track('kick', { channel: 3, mono: true }, 1)],
        ],
        [
            'a group',
            'kick$sc: 1\nsc: 2',
            [track('kick', { group: 'sc' }, 1), track('sc', {}, 2)],
        ],
        [
            'a binding stays scoped to its track',
            'kick: (a := 1) + a\nlog(typeof a)',
            [track('kick', {}, 2), 'undefined'],
        ],
        ['a value in parentheses', 'kick: (1)', [track('kick', {}, 1)]],
        ['a semicolon', 'kick: 1;\nlog(2)', [track('kick', {}, 1), 2]],
        [
            'comments',
            'kick: // one\n    1 // two\n;\nlog(2)',
            [track('kick', {}, 1), 2],
        ],
        ['a colon on its own line', 'kick\n:\n1', [track('kick', {}, 1)]],
        [
            'a line that could go on',
            'kick: 1\n++log.n\nlog(2)',
            [track('kick', {}, 1), 2],
        ],
    ])('%s', (_name, source, expected) => {
        expect(runTracks(source)).toEqual(expected);
    });

    test('the next statement never calls a track', () => {
        const source = 'kick: () => {}\n(log(1))';
        expect(runTracks(source)).toEqual([
            track('kick', {}, expect.any(Function)),
            1,
        ]);
    });

    test('a track’s label can be sent to another process', () => {
        const { trackCallSpans } = lower('S__kick$3m: 1');
        expect(structuredClone(trackCallSpans)).toEqual(trackCallSpans);
    });
});
