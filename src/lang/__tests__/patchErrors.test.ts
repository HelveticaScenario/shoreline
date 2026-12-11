import { describe, expect, test } from 'vitest';
import {
    BINDING_MESSAGES,
    DIAGNOSTIC_CODES,
    lowerShoreline,
    parseShoreline,
    validateShorelineAst,
} from '@shoreline/lang';
import { errorsIn } from './errorsIn';

describe('what a patch cannot hold at its top level', () => {
    const returns =
        '`return` only works inside a function. To skip tracks, comment them out.';
    const unsupported = (name: string) =>
        `Shoreline does not support \`${name}\`.`;
    const awaits = unsupported('await');
    const asyncs = unsupported('async');
    const later = (name: string) =>
        `${unsupported(name)} To play something over time, use a pattern.`;
    const imports = 'A patch cannot import from other files.';
    const exports = 'A patch cannot use `export`, except inside a namespace.';

    test.each([
        ['kick: $saw(1)\nreturn\nlead: $sine(2)', 'return', returns],
        ['if (true) { return $saw(1) }', 'return', returns],
        ['for (const x of []) return', 'return', returns],
        ['await 5', 'await', awaits],
        ['kick: $saw(await x)', 'await', awaits],
        ['for await (const x of xs) {}', 'await', awaits],
        ['await using x = y', 'await', awaits],
        ['const f = async () => 1', 'async', asyncs],
        ['const f = async x => x', 'async', asyncs],
        ['async function f() {}', 'async', asyncs],
        ['async function* f() {}', 'async', asyncs],
        ['const f = async function () {}', 'async', asyncs],
        ['class A { async m() {} }', 'async', asyncs],
        ['class A { static async *m() {} }', 'async', asyncs],
        ['const o = { async m() {} }', 'async', asyncs],
        ['const o = { async async() {} }', 'async', asyncs],
        ['setTimeout(() => {}, 100)', 'setTimeout', later('setTimeout')],
        ['const t = setInterval(f, 100)', 'setInterval', later('setInterval')],
        ['queueMicrotask(f)', 'queueMicrotask', later('queueMicrotask')],
        ['globalThis.setTimeout(f)', 'setTimeout', later('setTimeout')],
        ['const o = { isasync: async () => 1 }', 'async', asyncs],
        ['const o = { [async1]: async () => 1 }', 'async', asyncs],
        ['class A { @dec(asyncX) async m() {} }', 'async', asyncs],
        [
            'const p = Array.fromAsync([1])',
            'fromAsync',
            unsupported('Array.fromAsync'),
        ],
        ['const p = Promise.resolve(1)', 'Promise', unsupported('Promise')],
        ['new Promise(() => {})', 'Promise', unsupported('Promise')],
        ['let p: Promise<number>', 'Promise', unsupported('Promise')],
        ['type A = Awaited<number>', 'Awaited', unsupported('Awaited')],
        [
            "import { x } from 'y'\nkick: $saw(x)",
            "import { x } from 'y'",
            imports,
        ],
        ["import * as y from 'y'", "import * as y from 'y'", imports],
        ["import 'y'", "import 'y'", imports],
        ["import type { X } from 'y'", "import type { X } from 'y'", imports],
        ["import x = require('y')", "import x = require('y')", imports],
        [
            'namespace N { import x = require("y") }',
            'import x = require("y")',
            imports,
        ],
        [
            'declare module "x" { import a from "b" }',
            'import a from "b"',
            imports,
        ],
        ["kick: $saw((() => import('y'))())", "import('y')", imports],
        ["let x: import('y').X<number>", "import('y').X<number>", imports],
        ["type X = typeof import('y')", "import('y')", imports],
        [
            'const f = () => import.meta.url',
            'import.meta.url',
            'A patch cannot use `import.meta`.',
        ],
        ['export const x = 1', 'export', exports],
        ['export type A = number', 'export', exports],
        ['export interface A {}', 'export', exports],
        ['export enum A {}', 'export', exports],
        ['export {}', 'export', exports],
        ["export * from 'y'", "export * from 'y'", imports],
        ["export * as z from 'y'", "export * as z from 'y'", imports],
        ["export { a } from 'y'", "export { a } from 'y'", imports],
        ["export type { A } from 'y'", "export type { A } from 'y'", imports],
        [
            "export import x = require('y')",
            "export import x = require('y')",
            imports,
        ],
        [
            'declare module "x" { export * from "y" }',
            'export * from "y"',
            imports,
        ],
        [
            'namespace N { namespace M { export * from "y" } }',
            'export * from "y"',
            imports,
        ],
        ['export default 1', 'export', exports],
        ['export import z = N.q', 'export', exports],
        ['export = 1', 'export', exports],
        ['export as namespace X', 'export', exports],
    ])('%s', (source, text, message) => {
        expect(errorsIn(source)).toEqual([
            [text, DIAGNOSTIC_CODES.PATCH_SYNTAX, message],
        ]);
    });

    test.each([
        'function f() { return 1 }',
        'const o = { async() {}, setTimeout: 1, Promise: 2 }',
        'o.setTimeout(1)\no.Promise',
        'Array.from([1])\nconst Array = { fromAsync: 1 }\nArray.fromAsync',
        'const setTimeout = (f: () => void) => f()\nsetTimeout(() => {})',
        'function f(Promise) { return Promise }',
        'function* g() { yield 1 }',
        'type Promise = number\nlet x: Promise = 1',
        'interface Promise<T> { x: T }\nlet y: Promise<number>',
        'class A<Promise> { x!: Promise }',
        'function f<Awaited>(x: Awaited) {}',
        'class A { m() { return 1 } }',
        'const o = { get x() { return 1 } }',
        'namespace N { export const q = 1 }',
        'namespace N { export namespace M { export enum E { A } } }',
        'import z = N.q',
        'namespace N { export import z = M.q }',
        'const f = function () { return new.target }',
        'enum E { A }\nconst enum F { B }',
        'class P { constructor(public f: number) {} }',
    ])('%s is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test('a return leaves the rest of the patch as it is', () => {
        const source = 'if (x) return\nkick: $saw(seq := 1).amp(seq)';
        const { code, validation } = lowerShoreline(
            parseShoreline(source, { cache: false }),
            'check',
        );
        expect(validation.bindings.map((b) => b.name)).toEqual(['seq']);
        expect(code).toContain('$saw((seq = __sl_bind(1))).amp(seq)');
    });
});

describe('a name that lowered code keeps for itself', () => {
    test.each([
        ['const __sl_t0 = 1', '__sl_t0', '__sl_t0'],
        ['let { a: [__sl_x] } = y', '__sl_x', '__sl_x'],
        ['function __sl_bind() {}', '__sl_bind', '__sl_bind'],
        ['const f = (__sl_x: number) => 1', '__sl_x', '__sl_x'],
        ['class __sl_A {}', '__sl_A', '__sl_A'],
        ['a: $saw(__sl_x := 1)', '__sl_x', '__sl_x'],
        ['const \\u{5f}_sl_t0 = 1', '\\u{5f}_sl_t0', '__sl_t0'],
        ['const f = (\\u005f_sl_x?: number) => 1', '\\u005f_sl_x', '__sl_x'],
    ])('%s', (source, written, name) => {
        expect(errorsIn(source)).toEqual([
            [
                written,
                DIAGNOSTIC_CODES.GENERATED_NAME,
                `\`${name}\` cannot be declared: Shoreline keeps names that start with \`__sl_\` for itself.`,
            ],
        ]);
    });

    test.each([
        'const a = { __sl_x: 1 }.__sl_x',
        "const a = '__sl_x'",
        'class A { __sl_x = 1 }',
        'enum E { __sl_x }',
        'const __slow = 1',
    ])('%s is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });
});

describe('a name written before an argument', () => {
    test.each([
        ['$sine(v: 5)', 'v: 5', '5'],
        ['$sine(freq: 220).amp(1)', 'freq: 220', '220'],
        ['$sine(220).amp(level: x)', 'level: x', 'x'],
        ['$sine((v: 5))', 'v: 5', '5'],
        ['const f = () => $sine(v: 5)', 'v: 5', '5'],
    ])('%s', (source, text, value) => {
        expect(errorsIn(source)).toEqual([
            [
                text,
                DIAGNOSTIC_CODES.PATCH_SYNTAX,
                `\`${text}\` is not a value. Write \`${value}\`, or \`{ ${text} }\` for an option.`,
            ],
        ]);
    });

    test.each([
        '$sine(v: number := 5)',
        'const f = (v: 5) => v',
        '$sine({ v: 5 })',
        'f<number>(x)',
    ])('%s is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });
});

describe('a name bound with :=', () => {
    const written = (name: string) =>
        `\`${name}\` cannot get a new value: \`:=\` sets a name once, like \`const\`.`;
    const early = (name: string) =>
        `\`${name}\` is used before \`${name} :=\` gives it a value.`;

    test.each([
        ['$saw(seq := 1)\nseq = 5', ['seq']],
        ['seq = 5\n$saw(seq := 1)', ['seq']],
        ['$saw(n := 1)\nn += 1', ['n']],
        ['$saw(n := 1)\nn++', ['n']],
        ['$saw(n := 1)\n--n', ['n']],
        ['$saw(n := 1);\n[n] = [2]', ['n']],
        ['$saw(n := 1);\n({ a: n = 3, ...n } = o)', ['n', 'n']],
        ['$saw(n := 1)\nfor (n of [2]) {}', ['n']],
        ['$saw(n := 1)\nfor (n in {}) {}', ['n']],
        ['$saw(n := 1)\nconst f = () => { n = 2 }', ['n']],
        ['const f = (x) => [n := x, n = 2]', ['n']],
        ['c ? [n := 1, n++] : 0', ['n']],
    ])('gets no new value: %s', (source, names) => {
        expect(errorsIn(source)).toEqual(
            names.map((name) => [
                name,
                DIAGNOSTIC_CODES.INLINE_BINDING,
                written(name),
            ]),
        );
    });

    test.each([
        '$saw(n := 1)\nconst f = (n) => { n = 2 }',
        '$saw(n := 1)\n{ let n = 2; n = 3 }',
        'const f = (x) => $saw(n := x)\nlet n = 1\nn = 2',
        '$saw(n := 1)\no.n = 2',
        '$saw(n := 1)\nconst o = { n: 2 }',
        '$saw(n := 1)\nn.value = 2',
    ])('shares no value with another n: %s', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test.each([
        'const x = [n := 1, n := 2]',
        '$saw(n := 1)\n$saw(n := 2)',
        '$saw(n := n := 1)',
        'const n = 1\n$saw(n := 2)',
        '$saw(n := 1)\nconst n = 2',
        '$saw(n := 1)\nfunction n() {}',
        'const f = (n) => $saw(n := 1)',
        'const f = (n) => { $saw(n := 1) }',
        'function f(n) { $saw(n := 1) }',
        'try {} catch (n) { $saw(n := 1) }',
    ])('is the only n of its block: %s', (source) => {
        expect(errorsIn(source)).toEqual([
            [
                'n',
                DIAGNOSTIC_CODES.INLINE_BINDING,
                '`n` is already a name here: `:=` sets a name once, like `const`.',
            ],
        ]);
    });

    test.each([
        '$saw(n := 1)\nif (c) { $saw(n := 2) }',
        '$saw(n := 1)\nif (c) $saw(n := 2)',
        'const x = c ? (n := 1) : (n := 2)',
        '$saw(n := 1, () => (n := 2))',
        'const f = (n) => c ? (n := 1) : 0',
        'function f() { $saw(n := 1) }\nconst n = 2',
    ])('is a new n in a block of its own: %s', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test('is flagged where the second n is bound', () => {
        const source = 'const x = [n := 1, n := 2]';
        const { diagnostics, program } = parseShoreline(source);
        const [error] = validateShorelineAst({
            diagnostics,
            program,
            source,
        }).diagnostics;
        expect(error.start).toBe(source.lastIndexOf('n :='));
    });

    test.each([
        'out: $sine(a).amp(a := 1)',
        'out: $sine(1, { fm: a }).amp(a := $sine(3))',
        'out: $sine(a := $sine(a))',
        'out: $sine(a := [1, ...a])',
        'const x = [a, a := 1]',
        'const f = (n) => $sine(a).amp(a := n)',
        'c ? $sine(a).amp(a := 1) : 0',
        'o[a] = (a := 1)',
        'out: $sine(`${a} c`).amp(a := 1)',
        'if (c) $sine(a).amp(a := 1)',
        'out: $sine(x ? a : 1).amp(a := 1)',
        'class C { static x = a; [(a := 1)] = 2 }',
    ])('is not read before it has a value: %s', (source) => {
        expect(errorsIn(source)).toEqual([
            ['a', DIAGNOSTIC_CODES.INLINE_BINDING, early('a')],
        ]);
    });

    test.each([
        'out: $sine(a := 1).amp(a)',
        'out: $sine(() => a).amp(a := 1)',
        'out: $sine(function () { return a }).amp(a := 1)',
        'out: $sine(a := () => a)',
        'class C { x = a; [(a := 1)] = 2 }',
        'const { x = a } = { y: (a := 1) }',
        '({ x = a } = { y: (a := 1) })',
        'for (const { x = a } of (a := [])) {}',
        'const x: typeof a = (a := 1)',
        'out: $sine(x as typeof a).amp(a := 1)',
        'out: $sine((a) => a).amp(a := 1)',
        'for (const x of (a := [1])) { $sine(a) }',
        'if (c) $sine(1)\nelse if (a := 1) $sine(a)',
        'out: $sine(o.a).amp(a := 1)',
        'out: $sine({ a: 1 }).amp(a := 1)',
    ])('can be read: %s', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test('is the early one of two uses that are wrong', () => {
        expect(
            errorsIn('out: $sine(a, b).amp(a := 1, b := 2)').map(([t]) => t),
        ).toEqual(['a', 'b']);
    });
});

describe('where := cannot go', () => {
    const {
        NOT_A_NAME,
        UNSUPPORTED_IN_LOOP_HEAD,
        UNSUPPORTED_IN_SIGNATURE,
        UNSUPPORTED_IN_SUSPENDING_BRANCH,
    } = BINDING_MESSAGES;

    test.each([
        ['x.y := 1', ':=', NOT_A_NAME],
        ['while (a := 1) {}', 'a := 1', UNSUPPORTED_IN_LOOP_HEAD],
        ['do {} while (a := 1)', 'a := 1', UNSUPPORTED_IN_LOOP_HEAD],
        ['for (; a := 1;) {}', 'a := 1', UNSUPPORTED_IN_LOOP_HEAD],
        ['for (;; a := 1) {}', 'a := 1', UNSUPPORTED_IN_LOOP_HEAD],
        ['function f(p = (a := 1)) {}', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        ['const f = (p = (a := 1)) => p', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        ['function f({ p = (a := 1) }) {}', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        [
            'class C { constructor(public p = (a := 1)) {} }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        ['class C { x = (a := 1) }', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        ['class C { static x = (a := 1) }', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        [
            'function* f(x) { return x ? $sine(a := yield x) : 0 }',
            'a := yield x',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'function* f(x) { return x?.y(a := 1, yield x) ?? o?.y(yield (b := 1)) }',
            'b := 1',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'function* f(x) { x ??= [a := 1, yield x] }',
            'a := 1',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'function* f(x) { return x && (a := yield x) }',
            'a := yield x',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
    ])('%s', (source, text, message) => {
        expect(errorsIn(source)).toEqual([
            [text, DIAGNOSTIC_CODES.INLINE_BINDING, message],
        ]);
    });

    test.each(['f(a?: number := 1)', '(a?: number := 1)'])(
        'a name that may be left out: %s',
        (source) => {
            expect(errorsIn(source)).toEqual([
                [
                    'a?: number',
                    DIAGNOSTIC_CODES.PATCH_SYNTAX,
                    '`a?: number` is not a value. Write `number`, or `{ a?: number }` for an option.',
                ],
                [':=', DIAGNOSTIC_CODES.INLINE_BINDING, NOT_A_NAME],
            ]);
        },
    );

    test.each([
        'function* f(x) { return x ? (function* () { yield [a := yield x] })() : 0 }',
        'function* f(x) { return $sine(a := yield x) }',
    ])('%s is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });
});

describe('a := names a value inside a larger expression', () => {
    test.each([
        [
            'seq: Pattern := $`c2 eb2`',
            'seq: Pattern :=',
            '`:=` names a value inside a larger expression, not a whole track. Write `const seq: Pattern = $`c2 eb2`` to name the value, or `seq: $`c2 eb2`` for a track.',
        ],
        [
            'lead: n := $saw(1)',
            'lead: n :=',
            '`:=` names a value inside a larger expression, not a whole track. Write `const lead: n = $saw(1)` to name the value, or `lead: $saw(1)` for a track.',
        ],
        [
            'lead: (n := $saw(1))',
            'lead: (n :=',
            '`:=` names a value inside a larger expression, not a whole track. Write `const lead: n = $saw(1)` to name the value, or `lead: $saw(1)` for a track.',
        ],
        [
            'S_lead$2: n := $saw(1)',
            'S_lead$2: n :=',
            '`:=` names a value inside a larger expression, not a whole track. Write `S_lead$2: $saw(1)` for a track.',
        ],
        [
            'x := 1',
            'x :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x = 1`.',
        ],
        [
            '(x := 1)',
            '(x :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x = 1`.',
        ],
        [
            'function f() {\n  x: number := 1\n}',
            'x: number :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x: number = 1`.',
        ],
        [
            'if (true) {\n  x := $saw(1)\n    .lpf(1)\n}',
            'x :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x = …`.',
        ],
    ])('%j is refused', (source, text, message) => {
        expect(errorsIn(source)).toEqual([
            [text, DIAGNOSTIC_CODES.WHOLE_BINDING, message],
        ]);
    });

    test('each `:=` in a comma list that is a whole statement is refused', () => {
        const message = (name: string, value: string) =>
            `\`:=\` names a value inside a larger expression, not a whole statement. Write \`const ${name} = ${value}\`.`;
        expect(errorsIn('x := 1, y := 2')).toEqual([
            ['x :=', DIAGNOSTIC_CODES.WHOLE_BINDING, message('x', '1')],
            ['y :=', DIAGNOSTIC_CODES.WHOLE_BINDING, message('y', '2')],
        ]);
    });

    test.each([
        ['lead: (n := $saw(1)) as Collection', 'lead: (n :=', 'track'],
        ['lead: (n := $saw(1))!', 'lead: (n :=', 'track'],
        [
            'lead: <Collection>(n := $saw(1))',
            'lead: <Collection>(n :=',
            'track',
        ],
        ['lead: (n := $saw(1)) satisfies Collection', 'lead: (n :=', 'track'],
        ['(x := 1) as number', '(x :=', 'statement'],
    ])('%j, behind a type, is refused', (source, text, whole) => {
        expect(
            errorsIn(source).map(([found, code, message]) => [
                found,
                code,
                message.includes(`not a whole ${whole}.`),
            ]),
        ).toEqual([[text, DIAGNOSTIC_CODES.WHOLE_BINDING, true]]);
    });

    test.each([
        'lead: $saw(n := 1)',
        'lead: (n := $saw(1)).lpf(n)',
        'f(x := 1)',
        'const f = () => x := 1',
        'const y = (x := 1)',
    ])('%j is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });
});

test('text that does not parse has only its syntax error', () => {
    const source = [
        'kick: $saw(1)',
        "broken: $sine($'0 0', a, a := 1, ",
        'lead: $saw(220)',
    ].join('\n');
    expect(errorsIn(source).map(([, code]) => code)).toEqual([
        DIAGNOSTIC_CODES.SYNTAX,
    ]);
});

test('errors are in the order of their places', () => {
    expect(
        errorsIn("a$b: $group()\n$'c'\nreturn").map(([text]) => text),
    ).toEqual(['b', "$'c'", 'return']);
});
