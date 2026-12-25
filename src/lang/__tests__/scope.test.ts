import { describe, expect, test } from 'vitest';
import {
    buildScopes,
    parseShoreline,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import { bindingOf, read, text, writtenAt } from './scopeReading';

describe('bindings', () => {
    test.each<[string, string]>([
        ['const x = 1', 'const'],
        ['let x = 1', 'let'],
        ['var x = 1', 'var'],
        ['function x() {}', 'function'],
        ['class x {}', 'class'],
        ['enum x { A }', 'enum'],
        ['namespace x { export const a = 1 }', 'namespace'],
        ['import x = N.q', 'import'],
        ['import { x } from "m"', 'import'],
        ['f(x := 1)', 'inline'],
        ['const g = (x) => 1', 'param'],
        ['class A { constructor(readonly x: number) {} }', 'param'],
        ['try {} catch (x) {}', 'catch'],
    ])('%s declares a %s', (source, kind) => {
        const binding = bindingOf(source, 0);
        expect(binding).toMatchObject({ kind, name: 'x' });
        expect(text(source, binding?.node)).toMatch(/^x\b/);
        expect(binding?.scope.bindings.get('x')).toBe(binding);
    });

    test("a track's name is the part of its label without prefix and suffix", () => {
        const source = 'S_x$2: $saw(1)\nlead: f(x)';
        const { scopes, program } = read(source);
        const track = scopes.root.bindings.get('x');
        expect(track).toMatchObject({ init: null, kind: 'track' });
        expect(track?.node).toMatchObject({ end: 3, start: 2 });
        expect(scopes.parentOf(track!.node)).toBe(program.body[0]);
        expect(scopes.scopeAt(track!.node)).toBe(scopes.root);
    });

    test.each<[string, string, string | null]>([
        ['const', 'const x = 1; f(x)', '1'],
        ['const in a block', '{ const x = a.b(); f(x) }', 'a.b()'],
        ['using', '{ using x = a; f(x) }', 'a'],
        ['inline', '{ f(x := 1); f(x) }', '1'],
        ['inline in a branch', 'c ? f(x := 1, x) : 0', '1'],
        ['let', 'let x = 1; f(x)', null],
        ['var', 'var x = 1; f(x)', null],
        ['const without a value', 'declare const x: number; f(x)', null],
        ['destructured const', 'const { x } = a; f(x)', null],
        ['const of a loop', 'for (const x of a) f(x)', null],
        ['inline assigned later', '{ f(x := 1); x = 2 }', null],
        [
            'inline assigned in a function',
            '{ f(x := 1); const g = () => (x = 2) }',
            null,
        ],
        ['inline counted up', '{ f(x := 1); x++ }', null],
        ['inline destructured into', '{ f(x := 1); ({ a: [x] } = o) }', null],
        [
            'inline destructured with a default',
            '{ f(x := 1); [x = 3] = o }',
            null,
        ],
        ['inline looped over', '{ f(x := 1); for (x of a) {} }', null],
        ['inline cast and assigned', '{ f(x := 1); (x as any) = 2 }', null],
        ['inline bound twice', '{ f(x := 1); f(x := 2) }', null],
        ['const and inline', '{ const x = 1; f(x := 2) }', null],
        ['another x assigned', 'const x = 1; { let x = 2; x = 3 }', '1'],
    ])('the fixed value of %s: %s', (_name, source, expected) => {
        expect(text(source, bindingOf(source, 0)?.init)).toBe(expected);
    });

    test('references are in source order, without the declaring name', () => {
        const source =
            'f(x)\nconst x = 1\nconst g = (x) => x\n{ x }\nconst o = { x }\ng(x)';
        const binding = bindingOf(source, 1);
        const { scopes } = read(source);
        expect(scopes.references(binding!)).toEqual([]);
        const own = scopes.root.bindings.get('x')!;
        expect(scopes.references(own).map((n) => n.start)).toEqual(
            [0, 4, 5, 6].map((i) => writtenAt(source)[i]),
        );
        expect(scopes.references(own)).not.toContain(own.node);
    });
});

describe('scopes', () => {
    test('each scope is inside the one around it', () => {
        const source = 'function g(a) { for (const b of a) { const c = b } }';
        const { scopes, program } = read(source);
        let innermost: ShorelineNode = program;
        walkAst(program, (node) => {
            if (node.type === 'VariableDeclarator') {
                innermost = node;
            }
        });
        const chain: string[] = [];
        let scope: typeof scopes.root | null = scopes.scopeAt(innermost);
        for (; scope; scope = scope.parent) {
            chain.push(
                `${scope.node.type}(${[...scope.bindings.keys()].join()})`,
            );
        }
        expect(chain).toEqual([
            'BlockStatement(c)',
            'ForOfStatement(b)',
            'BlockStatement()',
            'FunctionDeclaration(a)',
            'Program(g)',
        ]);
    });

    test('code lowering wraps has a scope for its `:=` names', () => {
        const source = 'c ? f(x := 1) : 0';
        const { scope } = bindingOf(source, 0)!;
        expect(text(source, scope.node)).toBe('f(x := 1)');
        expect(scope.parent?.node.type).toBe('Program');
    });

    test('a loop wrapped for a `:=` name keeps its own scope inside', () => {
        const source = 'if (c) for (const a of (x := b)) f(a, x)';
        const { scopes, program } = read(source);
        let loop: ShorelineNode = program;
        walkAst(program, (node) => {
            if (node.type === 'ForOfStatement') {
                loop = node;
            }
        });
        const own = scopes.scopeAt(loop);
        expect([...own.bindings.keys()]).toEqual(['a']);
        expect([...(own.parent?.bindings.keys() ?? [])]).toEqual(['x']);
        expect(own.parent?.parent).toBe(scopes.root);
    });

    test('a patch that does not parse still has scopes', () => {
        const source = 'const x = 1\nlead: f(x)\nbroken: f(x,';
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(true);
        const scopes = buildScopes(program);
        const binding = scopes.root.bindings.get('x')!;
        expect(scopes.references(binding).map((n) => n.start)).toEqual(
            writtenAt(source).slice(1),
        );
        expect([...scopes.root.bindings.keys()]).not.toContain('✖');
    });
});
