import * as vm from 'node:vm';
import { describe, expect, test } from 'vitest';
import type { TrackLabel } from '@shoreline/lang';
import { transpile } from '../../lsp/__tests__/tscCompiler';
import { lower } from './loweringRunner';

/** Runs lowered JavaScript with unified `.sl` runtime stubs, returning what it logged. */
function run(js: string, globals: Record<string, unknown> = {}): unknown[] {
    const logged: unknown[] = [];
    const context = vm.createContext({
        __sl_in: (_name: string, fn: () => unknown) => fn(),
        __sl_track: (...args: unknown[]) => {
            logged.push(args);
            return args[1];
        },
        __sl_void: (name: string, _callStart: number, fn: () => unknown) => {
            const result = fn();
            if (result !== undefined) {
                throw new Error(
                    `Top-level call to ${name} must return void; assign it to a track or const`,
                );
            }
        },
        log: (...values: unknown[]) => {
            logged.push(...values);
        },
        ...globals,
    });
    new vm.Script(`'use strict'; {\n${js}\n}`, {
        filename: 'patch.js',
    }).runInContext(context);
    return logged;
}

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
        ['a later statement', 'const _ = { log(a := 2)\nlog(a) }', [2, 2]],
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
        [
            'a declaration',
            'const _ = { const x = (a := 1) + 1\nlog(x, a) }',
            [2, 1],
        ],
        [
            'a pattern default',
            'const _ = { const { x = (a := 1) } = {} as any\nlog(a) }',
            [1],
        ],
        ['the start of a statement', 'const _ = { (a := 1) && log(a) }', [1]],
        [
            'a block',
            'const _ = { { log(a := 1) }\nlog(typeof a) }',
            [1, 'undefined'],
        ],
        [
            'a loop body',
            'const _ = { for (const n of [1, 2]) {\n    log(v := n, v)\n} }',
            [1, 1, 2, 2],
        ],
        [
            'a loop closure',
            'const _ = { const fs = []\nfor (const n of [1, 2]) fs.push(() => v := n)\nlog(fs.map((f) => f()).join()) }',
            ['1,2'],
        ],
        [
            'a function body',
            'const _ = { function f(n: number) {\n    return [v := n, v]\n}\nlog(...f(3)) }',
            [3, 3],
        ],
        [
            'a method body',
            'const _ = { class C { m() { return [v := 4, v] } }\nlog(...new C().m()) }',
            [4, 4],
        ],
        [
            'a static block',
            'const _ = { class C { static { log(v := 5, v) } } }',
            [5, 5],
        ],
        [
            'an if without braces',
            'const _ = { if (true) log(a := 1)\nelse log(a := 2)\nlog(typeof a) }',
            [1, 'undefined'],
        ],
        [
            'an else without braces',
            'const _ = { if (false) log(1)\nelse log(a := 2) }',
            [2],
        ],
        [
            'an if without braces, with semicolons',
            'const _ = { if (true) log(a := 1); else log(a := 2); }',
            [1],
        ],
        [
            'an else if',
            'const _ = { if (false) log(1)\nelse if (a := 2) log(a) }',
            [2],
        ],
        ['an if condition', 'const _ = { if (a := 2) log(a)\nlog(a) }', [2, 2]],
        [
            'a for start',
            'const _ = { for (let i = (n := 2); i > 0; i--) log(n) }',
            [2, 2],
        ],
        [
            'a for-of value',
            'const _ = { for (const x of (a := [1])) log(a.length) }',
            [1],
        ],
        [
            'a for without braces',
            'const _ = { for (const n of [1, 2]) log(v := n) }',
            [1, 2],
        ],
        [
            'a while without braces',
            'const _ = { let i = 0\nwhile (i < 2) log(v := i++) }',
            [0, 1],
        ],
        [
            'a do without braces',
            'const _ = { let i = 0\ndo log(v := i++); while (i < 2) }',
            [0, 1],
        ],
        [
            'a switch value',
            'const _ = { switch (a := 1) { case 1: log(a) } }',
            [1],
        ],
        [
            'a switch case',
            'const _ = { switch (1) { case 1: log(a := 1); case 2: log(a) } }',
            [1, 1],
        ],
        [
            'a try',
            'const _ = { try { log(a := 1); throw 0 } catch { log(a := 2) } finally { log(a := 3) } }',
            [1, 2, 3],
        ],
        [
            'an arrow body',
            'const f = (n) => log(v := n, v)\nconst _ = f(1)',
            [1, 1],
        ],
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
            'const _ = { class A { x = 1 }\nclass B extends (K := A) {}\nlog(new B().x, K === A) }',
            [1, true],
        ],
        [
            'this in a branch',
            'const _ = { class A { x = 1; m() { return true && (a := this.x) } }\nlog(new A().m()) }',
            [1],
        ],
        [
            'a namespace',
            'const _ = { namespace N { export const q = (w := 2) + w }\nlog(N.q, typeof w) }',
            [4, 'undefined'],
        ],
        [
            'an enum',
            'const _ = { enum E { A = (x := 3), B = x + 1 }\nlog(E.A, E.B, x) }',
            [3, 4, 3],
        ],
        [
            'an import alias',
            'const _ = { namespace N { export const q = 3 }\nnamespace M { import z = N.q; log(z) } }',
            [3],
        ],
        [
            'a parameter property',
            'const _ = { class P { constructor(public f: number) {} }\nlog(new P(a := 3).f, a) }',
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
        [
            '||= taken',
            'const _ = { let z = 0\nlog(z ||= (x := 1), typeof x) }',
            [1],
        ],
        [
            '||= not taken',
            'const _ = { let z = 2\nlog(z ||= fail(x := 1), typeof x) }',
            [2],
        ],
        [
            '&&= taken',
            'const _ = { let z = 2\nlog(z &&= (x := 1), typeof x) }',
            [1],
        ],
        [
            '&&= not taken',
            'const _ = { let z = 0\nlog(z &&= fail(x := 1), typeof x) }',
            [0],
        ],
        [
            '??= taken',
            'const _ = { let z = null\nlog(z ??= (x := 1), typeof x) }',
            [1],
        ],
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
            'const _ = { const a = 3\no?.id(a := 1)\nlog(a) }',
            [3],
        ],
        [
            'what comes before the ?. is not in the branch',
            'const _ = { id(x := 1)?.toFixed()\nlog(x) }',
            [1],
        ],
        [
            'parentheses end an optional chain',
            'const _ = { (o?.id)(x := 1)\nlog(x) }',
            [1],
        ],
        [
            'a condition is not a branch',
            'const _ = { (x := 1) ? 2 : 3\nlog(x) }',
            [1],
        ],
        [
            'a left side is not a branch',
            'const _ = { (x := 0) || 3\nlog(x) }',
            [0],
        ],
        [
            '= is not a branch',
            'const _ = { let z = 0\nz = (x := 2)\nlog(x) }',
            [2],
        ],
    ])('%s', (_name, source, expected) => {
        const helpers = {
            id: (v: unknown) => v,
            o: { id: (v: unknown) => v },
        };
        const { outputText } = transpile(lower(source).code);
        expect(run(outputText, helpers)).toEqual(expected);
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
