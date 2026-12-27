import { describe, expect, test } from 'vitest';
import {
    buildPatchDocumentTree,
    isIdentifier,
    isInlineBindingExpression,
    lowerSlotsForRuntime,
    parseShoreline,
    validateShorelineAst,
    walkAst,
} from '@shoreline/lang';

describe('the parser reads `:=` among other colons', () => {
    test.each<[string, string[]]>([
        // A case's own colon
        ['switch (x) { case k: b := 1 }', ['b = 1']],
        ['switch (x) { case k:\n b := 1 }', ['b = 1']],
        ['switch (x) { case (a): b := 1 }', ['b = 1']],
        ['switch (x) { case y ? a : z: c := 1 }', ['c = 1']],
        [
            'switch (x) { case m.a: b := 1; default: c := 2 }',
            ['b = 1', 'c = 2'],
        ],
        ['switch (x) { case (b: T := y): 1 }', ['b: T = y']],
        ['switch (x) { case f(b: T := y): 1 }', ['b: T = y']],
        ['switch (x) { case y: (b: T := 1) }', ['b: T = 1']],
        ['switch (x) { case b: T := y: 1 }', ['b: T = y']],
        ['switch (x) { case () => { (b: T := 1) }: 2 }', ['b: T = 1']],
        // A ternary's own colon
        ['x ? a : b := 1', ['b = 1']],
        ['x ? a: T := 1 : b', ['a: T = 1']],
        ['x ? a[b: T := 1] : c', ['b: T = 1']],
        ['x ? `${y: T := 1}` : z', ['y: T = 1']],
        ['x ? f(y: T := 1) : z', ['y: T = 1']],
        ['x ? [y: T := 1] : z', ['y: T = 1']],
        ['x ? { k: (y: T := 1) } : z', ['y: T = 1']],
        ['x ? class { [y: T := 1]() {} } : z', ['y: T = 1']],
        ['x ? n => n : m := 2', ['m = 2']],
        ['x ? (n) => n : m := 2', ['m = 2']],
        ['x ? async (n) => n : m := 2', ['m = 2']],
        ['x ? <T>(n: T) => n : m := 2', ['m = 2']],
        ['x ? (n) => (m: T := n) : 2', ['m: T = n']],
        ['x ? a ? b : c := 1 : d', ['c = 1']],
        ['x ? a ? b: T := 1 : c : d', ['b: T = 1']],
        ['x ? (a ? b : c := 1) : d', ['c = 1']],
        ['x ? a : b ? c : d := 1', ['d = 1']],
        ['x ? y ? z ? a : b := 1 : c : d', ['b = 1']],
        ['x ? a ? b ? c : d := 1 : e : g', ['d = 1']],
        ['w ? x ? y ? z ? a : b := 1 : c : d : e', ['b = 1']],
        ['x ? y ? z ? a: T := 1 : b : c : d', ['a: T = 1']],
        ['x ? y ? a: T := 1 : z ? b : c := 2 : d', ['a: T = 1', 'c = 2']],
        [
            'x ? c ? d : y := a : z := w: A[] := g',
            ['y = a', 'z = w: A[] := g', 'w: A[] = g'],
        ],
        [
            'x ? a : b := c ? d: A[] := e : g',
            ['b = c ? d: A[] := e : g', 'd: A[] = e'],
        ],
        [
            'x ? y ? z ? a : b : c : n := async (): T[] => d',
            ['n = async (): T[] => d'],
        ],
        ['x ? y ? p : b := a : z ? c: A[] := d : e', ['b = a', 'c: A[] = d']],
        ['x ? c : n := (): T[] => b', ['n = (): T[] => b']],
        ['x ? y ? a : c := z : (n: T): T => n', ['c = z']],
        ['x ? a : b := <T,>(n: T): T => n', ['b = <T,>(n: T): T => n']],
        // Computed names
        ["class A { [k := 'm']() {} }", ["k = 'm'"]],
        ["class A { [k: T := 'm'] = 1 }", ["k: T = 'm'"]],
        ['class A { [k: string]: number; [l := 1] = 2 }', ['l = 1']],
        ['x = { [k := 1]: 2 }', ['k = 1']],
        // Names TypeScript reads as keywords
        ['type := 5', ['type = 5']],
        ['kick: module := 1', ['module = 1']],
        // A label takes the colon that could start a type
        ["x: string := 'c'", ["string = 'c'"]],
    ])('%s binds %j', (source, expected) => {
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(false);
        const found: string[] = [];
        walkAst(program, (node) => {
            if (isInlineBindingExpression(node)) {
                expect(isIdentifier(node.id)).toBe(true);
                expect(source.slice(node.operatorStart, node.operatorEnd)).toBe(
                    ':=',
                );
                const name = source.slice(node.id.start, node.id.end);
                const type = node.typeAnnotation
                    ? source.slice(
                          node.typeAnnotation.start,
                          node.typeAnnotation.end,
                      )
                    : '';
                found.push(
                    `${name}${type} = ${source.slice(node.right.start, node.right.end)}`,
                );
            }
        });
        expect(found).toEqual(expected);
    });

    test.each([
        ['f ? (a) : n => n + 1', 'Identifier', 'ArrowFunctionExpression'],
        ['f ? async (a) : n => n', 'CallExpression', 'ArrowFunctionExpression'],
        ['f ? (a) : (b) => c', 'Identifier', 'ArrowFunctionExpression'],
        ['f ? (a): n => n + 1 : 2', 'ArrowFunctionExpression', 'Literal'],
        ['f ? async (a): T => a : 2', 'ArrowFunctionExpression', 'Literal'],
        [
            'f ? (a) => (b) : c => d',
            'ArrowFunctionExpression',
            'ArrowFunctionExpression',
        ],
        ['f ? (a) : b ? (c) : d => e', 'Identifier', 'ConditionalExpression'],
        ['f ? (a) : n => (x := n)', 'Identifier', 'ArrowFunctionExpression'],
    ])('the branches of %s are %s and %s', (source, consequent, alternate) => {
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(false);
        expect(program.body[0]).toMatchObject({
            expression: {
                alternate: { type: alternate },
                consequent: { type: consequent },
            },
        });
    });

    test.each([
        'f = x ? (a) : (b = (c): T => x) => a',
        'y = x ? (n) : { [(b): P => b]: c }',
        'y = x ? (a) : (b = <T,>(x): T => n) => a',
        'y = x ? c : (a?: T) => (n = (q): T => b) => a',
        'y = x ? (a): T => b : (c): T => d',
        'y = x ? a ? (b) : c : (d) : e => e',
        'y = x ? async (a): T => b : async (c) => d',
    ])('a `:=` further on leaves %s as it is', (source) => {
        const read = (text: string): unknown => {
            const { program, recovered } = parseShoreline(text, {
                cache: false,
            });
            expect(recovered, text).toBe(false);
            return program.body[0];
        };
        expect(read(`${source}\nlead: $saw(seq := 1).amp(seq)`)).toEqual(
            read(source),
        );
    });
});

describe('`:=` in a top-level destructuring default', () => {
    test('is scoped to the default, as in a top-level initializer', () => {
        const parsed = parseShoreline('const { a = $sine(f := 1) } = {}', {
            cache: false,
        });
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);
        const { code } = lowerSlotsForRuntime(buildPatchDocumentTree(parsed));
        expect(code).toContain(
            'const { a = (() => { let f; return $sine((f = 1)); })() } = {};',
        );
    });
});
