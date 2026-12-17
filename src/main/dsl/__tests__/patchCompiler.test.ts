/** What compiling a patch refuses and keeps, and that a refusal is clear. */
import { describe, expect, test } from 'vitest';
import { client, startClient } from '../../../lsp/__tests__/sharedClient';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import { compiledPatch, refusals, runFailure } from './runPatch';

describe('a patch that compiles', () => {
    test('is plain data', () => {
        const source = 'const f: number = 220\nkick: $saw(f)';
        const patch = compiledPatch(source);
        expect(patch.source).toBe(source);
        expect(structuredClone(patch)).toEqual(patch);
    });

    test.each([
        ['nothing', ''],
        ['a patch', 'a: 1'],
        ["a comment like the map's", 'a: 1\n//# sourceMappingURL=b.map'],
    ])('of %s keeps its map out of the code', (_what, source) => {
        const { jsCode, sourceMapText } = compiledPatch(source);
        expect(jsCode).not.toMatch(/sourceMappingURL=(?!b\.map)/);
        expect(JSON.parse(sourceMapText)).toMatchObject({
            mappings: expect.any(String),
            version: 3,
        });
    });

    test("keeps what looks like a map's comment in a string", () => {
        const { jsCode } = compiledPatch(
            'const s = `x\n//# sourceMappingURL=foo`',
        );
        expect(jsCode).toContain('`x\n//# sourceMappingURL=foo`');
    });

    test.each([
        'declare namespace N { const a: 1 }',
        'declare module "x" { export {} }',
        'namespace N { export const a = 1 }\nimport b = N.a\na: $saw(b)',
        'namespace A.B { export const c = 1 }',
        'abstract class A { abstract m(): void; abstract accessor x: 1 }',
        'declare class A { accessor x: number; m(): void }',
        'class A { static static = 2 }',
        'class A { accessor = 1; module = 2; override = 3 }',
        'class A { constructor(public x = 1) {} }',
        'class A { m() {} }\nclass B extends A { override m() {} }',
        'class A { static {} }',
        'let x\n;(x as any) = 1',
        'const n = (<any>2) ** 2 + <any>(2 ** 2)',
        'function f(this: any, a?, b) {}',
        'const module = 1\nconst o = { module }',
        'for (const x of [1] as number[]) {}',
        'class A { readonly static x = 1 }',
        'abstract class A { static abstract x: number }',
        'class A { abstract accessor x: number }',
        'class A { declare *g() {} async m() {} }',
        'class A { declare async m() {} }',
        'class A { declare [k: string]: any }',
        'type T = [a?: 1, b: 2]',
        'const c = class extends Object { override m() {} }',
    ])('runs: %j', (source) => {
        expect(runFailure(source)).toBeNull();
    });
});

describe('a patch that cannot run', () => {
    test('is refused with every error it has', () => {
        expect(
            refusals("kick: $tr909.kick($'0 0')\n$slider(name, 1, 0, 5)"),
        ).toEqual([
            ["$'0 0'", expect.stringContaining('Patterns use backticks')],
            ['name', expect.stringContaining('$slider()')],
        ]);
    });

    test('names the line of the class member it is refused for', () => {
        expect(runFailure('a: 1\nclass A {\n  override m() {}\n}')).toBe(
            "DSL execution error: This member cannot have an 'override' modifier because its containing class does not extend another class. (line 3)",
        );
    });

    test('is refused once for text the parser reads twice', () => {
        const source = 'const f = (a = class { override m() {} }) => a';
        expect(refusals(source)).toHaveLength(1);
    });

    test.each([
        ['class A { get a(b) { return 1 } }', /Getter must not have/],
        ['class A {\n constructor() {}\n constructor(a) {} }', /one constr/],
        ['const a = 1\nconst a = 2', /'a' has already been declared/],
        ['break', /Illegal break statement/],
        ['continue', /Illegal continue statement/],
        ['with (a) {}', /with statement/],
        ['let let', /strict mode reserved word/],
        ['switch (1) { default: default: }', /More than one default/],
        ['a: 1\nfor (;;) { break nowhere }', /Undefined label 'nowhere'/],
        ['a: 1\nlet t = "\u{1d11e}"\t\t; break nowhere', /label 'nowhere'/],
        ['﻿break nowhere', /label 'nowhere'/],
        ['let t = `\n  ^^\n`; break nowhere', /label 'nowhere'/],
    ])('fails on its own line when it starts: %j', (source, message) => {
        const line = source.split('\n').length;
        const failure = runFailure(source);
        expect(failure).toMatch(message);
        expect(failure).toMatch(new RegExp(`\\(line ${line}\\)$`));
    });
});

describe('the language server', () => {
    startClient();

    test.each([
        ['a plain patch', "kick: $saw('c2')"],
        [
            'a patch with types',
            'type Pitch = number\nconst q: Pitch = 2\nkick: $saw(q)',
        ],
        [
            'labels and bindings',
            'const seq = $`c e`\nlead: $sine(seq).amp(level := 0.5)\nbass: $saw(seq)',
        ],
        [
            'a refused patch',
            "kick: $tr909.kick($'0 0')\nconst s = $slider(name, 1, 0, 5)",
        ],
        ["a comment like the map's", 'a: 1\n//# sourceMappingURL=b.map'],
        ['no text', ''],
    ])('compiles %s as the test suites do', async (_what, source) => {
        expect(await client.compile(source)).toEqual(
            compilePatch(source, 'sl2'),
        );
    });
});
