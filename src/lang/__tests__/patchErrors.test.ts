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
    const blockReturns =
        '`return` is not allowed inside a block expression; the last expression is returned automatically.';
    const awaits = '`await` only works inside an async function.';
    const imports = 'A patch cannot import from other files.';
    const exports = 'A patch cannot use `export`, except inside a namespace.';

    test.each([
        ['kick: $saw(1)\nreturn\nlead: $sine(2)', 'return', returns],
        ['const _ = { if (true) { return $saw(1) } }', 'return', blockReturns],
        ['const _ = { for (const x of []) return }', 'return', blockReturns],
        ['await 5', 'await', awaits],
        ['kick: $saw(await x)', 'await', awaits],
        ['for await (const x of xs) {}', 'await', awaits],
        ['await using x = y', 'await', awaits],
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
            'const _ = { namespace N { import x = require("y") } }',
            'import x = require("y")',
            imports,
        ],
        [
            'const _ = { declare module "x" { import a from "b" } }',
            'import a from "b"',
            imports,
        ],
        ["kick: $saw((() => import('y'))())", "import('y')", imports],
        [
            "const x: import('y').X<number> = 1",
            "import('y').X<number>",
            imports,
        ],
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
            'const _ = { declare module "x" { export * from "y" } }',
            'export * from "y"',
            imports,
        ],
        [
            'const _ = { namespace N { namespace M { export * from "y" } } }',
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
        'const _ = { function f() { return 1 } }',
        'const f = async () => { await 1; for await (const x of y) {} }',
        'const _ = { class A { m() { return 1 } } }',
        'const o = { get x() { return 1 } }',
        'const _ = { namespace N { export const q = 1 } }',
        'const _ = { namespace N { export namespace M { export enum E { A } } } }',
        'const _ = { namespace N { import z = M.q } }',
        'const _ = { namespace N { export import z = M.q } }',
        'const f = function () { return new.target }',
        'const _ = { enum E { A }\nconst enum F { B } }',
        'const _ = { class P { constructor(public f: number) {} } }',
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
        ['const _ = { let { a: [__sl_x] } = y }', '__sl_x', '__sl_x'],
        ['const _ = { function __sl_bind() {} }', '__sl_bind', '__sl_bind'],
        ['const f = (__sl_x: number) => 1', '__sl_x', '__sl_x'],
        ['const _ = { class __sl_A {} }', '__sl_A', '__sl_A'],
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
        'const _ = { class A { __sl_x = 1 } }',
        'const _ = { enum E { __sl_x } }',
        'const __slow = 1',
    ])('%s is fine', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });
});

describe('a name written before an argument', () => {
    test.each([
        ['$sine(v: 5)', 'v: 5', '5'],
        ['out: $sine(freq: 220).amp(1)', 'freq: 220', '220'],
        ['out: $sine(220).amp(level: x)', 'level: x', 'x'],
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
        ['const _ = { $saw(seq := 1)\nseq = 5 }', ['seq']],
        ['const _ = { seq = 5\n$saw(seq := 1) }', ['seq']],
        ['const _ = { $saw(n := 1)\nn += 1 }', ['n']],
        ['const _ = { $saw(n := 1)\nn++ }', ['n']],
        ['const _ = { $saw(n := 1)\n--n }', ['n']],
        ['const _ = { $saw(n := 1);\n[n] = [2] }', ['n']],
        ['const _ = { $saw(n := 1);\n({ a: n = 3, ...n } = o) }', ['n', 'n']],
        ['const _ = { $saw(n := 1)\nfor (n of [2]) {} }', ['n']],
        ['const _ = { $saw(n := 1)\nfor (n in {}) {} }', ['n']],
        ['const _ = { $saw(n := 1)\nconst f = () => { n = 2 } }', ['n']],
        ['const f = (x) => [n := x, n = 2]', ['n']],
        ['const _ = c ? [n := 1, n++] : 0', ['n']],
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
        'const _ = { $saw(n := 1)\nconst f = (n) => { n = 2 } }',
        'const _ = { $saw(n := 1)\n{ let n = 2; n = 3 } }',
        'const _ = { const f = (x) => $saw(n := x)\nlet n = 1\nn = 2 }',
        'const _ = { $saw(n := 1)\no.n = 2 }',
        'const _ = { $saw(n := 1)\nconst o = { n: 2 } }',
        'const _ = { $saw(n := 1)\nn.value = 2 }',
    ])('shares no value with another n: %s', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test.each([
        'const x = [n := 1, n := 2]',
        'const _ = { $saw(n := 1)\n$saw(n := 2) }',
        '$saw(n := n := 1)',
        'const _ = { const n = 1\n$saw(n := 2) }',
        'const _ = { $saw(n := 1)\nconst n = 2 }',
        'const _ = { $saw(n := 1)\nfunction n() {} }',
        'const f = (n) => $saw(n := 1)',
        'const f = (n) => { $saw(n := 1) }',
        'const _ = { function f(n) { $saw(n := 1) } }',
        'const _ = { try {} catch (n) { $saw(n := 1) } }',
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
        'const _ = { $saw(n := 1)\nif (c) { $saw(n := 2) } }',
        'const _ = { $saw(n := 1)\nif (c) $saw(n := 2) }',
        'const x = c ? (n := 1) : (n := 2)',
        '$saw(n := 1, () => (n := 2))',
        'const f = (n) => c ? (n := 1) : 0',
        'const f = () => { $saw(n := 1) }\nconst n = 2',
        'const a = $saw(n := 1)\nconst b = $saw(n := 2)',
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
        'const _ = c ? $sine(a).amp(a := 1) : 0',
        'const _ = { o[a] = (a := 1) }',
        'out: $sine(`${a} c`).amp(a := 1)',
        'const _ = { if (c) $sine(a).amp(a := 1) }',
        'out: $sine(x ? a : 1).amp(a := 1)',
        'const _ = { class C { static x = a; [(a := 1)] = 2 } }',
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
        'const _ = { class C { x = a; [(a := 1)] = 2 } }',
        'const _ = { const { x = a } = { y: (a := 1) } }',
        'const _ = { ({ x = a } = { y: (a := 1) }) }',
        'const _ = { for (const { x = a } of (a := [])) {} }',
        'const _ = { const x: typeof a = (a := 1) }',
        'out: $sine(x as typeof a).amp(a := 1)',
        'out: $sine((a) => a).amp(a := 1)',
        'const _ = { for (const x of (a := [1])) { $sine(a) } }',
        'const _ = { if (c) $sine(1)\nelse if (a := 1) $sine(a) }',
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
        ['const _ = { x.y := 1 }', ':=', NOT_A_NAME],
        ['const _ = { while (a := 1) {} }', 'a := 1', UNSUPPORTED_IN_LOOP_HEAD],
        [
            'const _ = { do {} while (a := 1) }',
            'a := 1',
            UNSUPPORTED_IN_LOOP_HEAD,
        ],
        [
            'const _ = { for (; a := 1;) {} }',
            'a := 1',
            UNSUPPORTED_IN_LOOP_HEAD,
        ],
        [
            'const _ = { for (;; a := 1) {} }',
            'a := 1',
            UNSUPPORTED_IN_LOOP_HEAD,
        ],
        [
            'const _ = { function f(p = (a := 1)) {} }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        ['const f = (p = (a := 1)) => p', 'a := 1', UNSUPPORTED_IN_SIGNATURE],
        [
            'const _ = { function f({ p = (a := 1) }) {} }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        [
            'const _ = { class C { constructor(public p = (a := 1)) {} } }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        [
            'const _ = { class C { x = (a := 1) } }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        [
            'const _ = { class C { static x = (a := 1) } }',
            'a := 1',
            UNSUPPORTED_IN_SIGNATURE,
        ],
        [
            'const _ = { async function f(x) { return x ? $sine(a := await x) : 0 } }',
            'a := await x',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'const _ = { async function f(x) { return x?.y(a := 1, await x) ?? o?.y(await (b := 1)) } }',
            'b := 1',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'const _ = { async function f(x) { x ??= [a := 1, await x] } }',
            'a := 1',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
        [
            'const _ = { function* f(x) { return x && (a := yield x) } }',
            'a := yield x',
            UNSUPPORTED_IN_SUSPENDING_BRANCH,
        ],
    ])('%s', (source, text, message) => {
        expect(errorsIn(source)).toEqual([
            [text, DIAGNOSTIC_CODES.INLINE_BINDING, message],
        ]);
    });

    test.each(['f(a?: number := 1)', 'const _ = (a?: number := 1)'])(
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
        'const _ = { async function f(x) { return x ? (async () => [a := await x])() : 0 } }',
        'const _ = { async function f(x) { return $sine(a := await x) } }',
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
            'const _ = { x := 1 }',
            'x :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x = 1`.',
        ],
        [
            'const _ = { (x := 1) }',
            '(x :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x = 1`.',
        ],
        [
            'const f = () => {\n  x: number := 1\n}',
            'x: number :=',
            '`:=` names a value inside a larger expression, not a whole statement. Write `const x: number = 1`.',
        ],
        [
            'const _ = { if (true) {\n  x := $saw(1)\n    .lpf(1)\n} }',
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
        expect(errorsIn('const _ = { x := 1, y := 2 }')).toEqual([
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
        ['const _ = { (x := 1) as number }', '(x :=', 'statement'],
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
        errorsIn("a$b: $group()\nconst p = $'c'\nreturn").map(([text]) => text),
    ).toEqual(['b', "$'c'", 'return']);
});
