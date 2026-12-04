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
        ['const x = await y', 'AwaitExpression'],
    ])('%s', (source, type) => {
        expect(nodeTypes(source)).toContain(type);
        // The same text between tracks, and as it runs.
        strictParse(`kick: $saw(1)\n${source}\nbass: $sine(2)`);
        expect(lowerShoreline(parseShoreline(source), 'runtime').code).toBe(
            source,
        );
    });
});

describe('errors about meaning leave the tree whole', () => {
    test.each([
        'const x = 1\nconst x = 2',
        'let x = 1\nvar x = 2',
        'function f() {}\nfunction f() {}',
        'type A = 1\ntype A = 2',
        'import x = N.y\nimport x = N.z',
        'function f(a, a) {}',
        'const f = (a, a) => a',
        'export { missing }',
        'export const x = 1\nexport { x }',
        "const x = '\\1\\8'",
        'const x = 010 + 08',
        'delete x',
        'with (x) y',
        'eval = 1',
        'let let = 1',
        'private = 1',
        'function f() { "use strict"; delete x }',
        'class A { m() { delete x; return 010 } }',
        '({ __proto__: 1, __proto__: 2 })',
        'break',
        'continue missing',
        'outer: outer: for (;;) {}',
        'new.target',
        'super.x()',
        'class A { m() { super() } }',
        'class A { constructor() {} constructor() {} }',
        'class A { #x = 1; #x = 2 }',
        'class A { m() { return this.#missing } }',
        'class A { abstract m(): void }',
        'class A { readonly private x = 1 }',
        'class A { get x(y) { return 1 } }',
        'switch (x) { default: default: }',
        'const x',
        'const { x }',
        'function f({ x }?: A) {}',
        'declare const x: number = 1',
        'return',
        'return $sine(1)',
        'await x',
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
