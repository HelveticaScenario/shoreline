import { describe, expect, test } from 'vitest';
import { lowerShoreline, parseShoreline, walkAst } from '@shoreline/lang';
import { strictParse } from './strictParse';

function nodeTypes(source: string): Set<string> {
    const types = new Set<string>();
    walkAst(strictParse(source), (node) => {
        types.add(node.type);
    });
    return types;
}

describe('TypeScript the patch parser adds to its library', () => {
    test.each([
        // `const` type parameters.
        ['type A = <const T>(x: T) => T', 'TSFunctionType'],
        ['type A = new <const T>(x: T) => T', 'TSConstructorType'],
        ['interface A { m<const T>(x: T): T }', 'TSMethodSignature'],
        [
            'interface A { <const T>(x: T): T; new <const T>(x: T): A }',
            'TSConstructSignatureDeclaration',
        ],
        // Import types with options or a comma at the end.
        [
            "type A = import('x', { with: { 'resolution-mode': 'import' } }).Y<B>",
            'TSImportType',
        ],
        ["type A = typeof import('x',)", 'TSImportType'],
        // Casts before a loop's `of` or `in`.
        ['for ((a as any) of b) {}', 'TSAsExpression'],
        ['for (a.b as any of c) {}', 'TSAsExpression'],
        ['for ((a!) in b) {}', 'TSNonNullExpression'],
        ['for (<any>a of b) {}', 'TSTypeAssertion'],
        // Top-level `using` and `await`.
        ['using x = y()', 'VariableDeclaration'],
        [
            'const x = await y',
            'AwaitExpression',
            'const x = __sl_in("x", () => (await y));',
        ],
    ])('%s', (source, type, expectedRuntime = source) => {
        expect(nodeTypes(source)).toContain(type);
        // The same text between tracks, and as it runs.
        strictParse(`kick: $saw(1)\n${source}\nbass: $sine(2)`);
        expect(lowerShoreline(parseShoreline(source), 'runtime').code).toBe(
            expectedRuntime,
        );
    });
});

describe('errors about meaning leave the tree whole', () => {
    test.each([
        'export { missing }',
        'const x',
        'return $sine(1)',
        'super.x()',
        'class A { m() { return this.#missing } }',
        'await x',
        // Redeclared names.
        'const x = 1\nconst x = 2',
        'type A = 1\ntype A = 2',
        // Strict mode, which a module and a class body turn on.
        "const x = '\\1\\8'",
        'delete x',
        'class A { m() { delete x; return 010 } }',
        // One for each error left to the type checker.
        'class A { #x = 1; #x = 2 }',
        'const f = (a, a) => a',
        '({ __proto__: 1, __proto__: 2 })',
        'break',
        'outer: outer: for (;;) {}',
        'switch (x) { default: default: }',
        'class A { constructor() {} constructor() {} }',
        'class A { m() { super() } }',
        'let let = 1',
        'class A { get x(y) { return 1 } }',
        'class A { set x(...y) {} }',
        'let x: readonly string',
        'class A { get constructor() { return 1 } }',
        'declare const x: number = 1',
        'declare const x = f()',
        'function f({ x }?: A) {}',
        'class A { constructor(private { x }) {} }',
        'type A = [a?, b]',
        // Errors that refuse a run and leave the tree whole.
        'new.target',
        'class A { abstract m(): void }',
        'class A { readonly private x = 1 }',
    ])('%s', (source) => {
        strictParse(source);
        strictParse(`kick: $saw(1)\n${source}\nbass: $sine(2)`);
    });

    test('a repeated name keeps `:=` on the lines around it', () => {
        expect(
            nodeTypes(
                'const x = 1\nconst x = 2\nlead: $saw(seq := $`c e`).amp($perc(seq))',
            ),
        ).toContain('InlineBindingExpression');
    });

    test('a top-level return is a statement of its own', () => {
        const { body } = strictParse('kick: $saw(1)\nreturn\nlead: $sine(2)');
        expect(body.map((n) => n.type)).toEqual([
            'TrackStatement',
            'ReturnStatement',
            'TrackStatement',
        ]);
    });
});
