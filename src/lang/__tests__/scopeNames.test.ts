import { describe, expect, test } from 'vitest';
import { names } from './scopeReading';

describe('what a name refers to', () => {
    test.each<[string, string, string]>([
        // Globals
        ['a global', 'f(x)', '-'],
        ['a global beside another name', 'const y = 1; f(x)', '-'],

        // The patch
        ['const', 'const x = 1; f(x)', '0 0'],
        ['let', 'let x = 1; f(x)', '0 0'],
        ['var', 'var x = 1; f(x)', '0 0'],
        ['using', '{ using x = 1; f(x) } f(x)', '0 0 -'],
        ['read before it is declared', 'f(x); const x = 1', '1 1'],
        ['destructured', 'const { x, a: [y = x] } = o; f(x)', '0 0 0'],
        ['destructured with a default', 'const { a: x = 1 } = o; f(x)', '0 0'],
        ['a rest element', 'const [a, ...x] = o; f(x)', '0 0'],
        ['var twice', 'var x = 1; var x = 2; f(x)', '0 0 0'],

        // Tracks and `:=` names
        ['track', 'x: f(1)\nlead: f(x)', '0 0'],
        ['a muted track', '_x: f(1)\nlead: f(x)', '0 0'],
        ['track read before its label', 'lead: f(x)\nx: f(1)', '1 1'],
        ['track shadowed', 'x: f(1)\n{ const x = 1; f(x) } f(x)', '0 1 1 0'],
        ['inline', 'lead: f(x := 1, x)\nbass: f(x)', '0 0 -'],
        ['inline in a const', 'const a = f(x := 1, x); f(x)', '0 0 -'],
        ['inline in a block', '{ f(x := 1); f(x) } f(x)', '0 0 -'],
        [
            'inline in a function body',
            'function g() { f(x := 1); f(x) } f(x)',
            '0 0 -',
        ],
        [
            'inline in an arrow value',
            'const g = () => f(x := 1, x); f(x)',
            '0 0 -',
        ],
        ['inline as an arrow value', 'const g = () => (x := x); f(x)', '0 0 -'],
        ['inline in a ?: branch', 'c ? f(x := 1, x) : f(x); f(x)', '0 0 - -'],
        ['inline in a ?: test', '{ f(x := 1) ? f(x) : f(x); f(x) }', '0 0 0 0'],
        ['inline after &&', 'c && f(x := 1, x); f(x)', '0 0 -'],
        ['inline in an optional call', 'g?.(x := 1); f(x)', '0 -'],
        ['inline in a braceless if', 'if (c) f(x := 1, x); else f(x)', '0 0 -'],
        [
            'inline in a braceless loop',
            'for (const a of b) f(x := a, x); f(x)',
            '0 0 -',
        ],
        [
            'inline in a loop head',
            '{ for (const a of (x := b)) f(x); f(x) }',
            '0 0 0',
        ],
        [
            'inline in a switch case',
            'switch (a) { case 1: f(x := 1); case 2: f(x) } f(x)',
            '0 0 -',
        ],
        [
            'inline in a static block',
            'class A { static { f(x := 1); f(x) } } f(x)',
            '0 0 -',
        ],
        [
            'inline shadows an outer name',
            'const x = 1; { f(x := 2, x) } f(x)',
            '0 1 1 0',
        ],
        [
            'inline in two branches',
            'c ? f(x := 1, x) : f(x := 2, x)',
            '0 0 2 2',
        ],
        [
            'inline in nested branches',
            'c ? f(x := 1, d ? f(x := 2, x) : x) : x',
            '0 1 1 0 -',
        ],
        [
            'inline where it is not supported',
            'function g(a = (x := 1)) {} f(x)',
            '- -',
        ],
        ['a const wins over a track', 'x: f(1)\nconst x = 1\nf(x)', '- 1 1'],
        [
            'a const wins over an inline name',
            '{ f(x := 1); const x = 2; f(x) }',
            '0 1 1',
        ],

        // Functions
        ['function', 'function x() {} f(x)', '0 0'],
        [
            'function overloads',
            'function x(): void; function x() {} f(x)',
            '0 0 0',
        ],
        ['a function in a block', '{ function x() {} f(x) } f(x)', '0 0 -'],
        ['param', 'function g(x) { f(x) } f(x)', '0 0 -'],
        ['arrow param', 'const g = (x) => x; f(x)', '0 0 -'],
        ['destructured param', 'const g = ({ x, y = x }) => x', '0 0 0'],
        ['a rest param', 'const g = (...x) => x', '0 0'],
        [
            'param default reads an earlier param',
            'const g = (x, y = x) => y',
            '0 0',
        ],
        [
            'param default reads outside the body',
            'const x = 1; function g(a = x) { const x = 2; f(x) }',
            '0 0 2 2',
        ],
        [
            'var named after a param',
            'function g(x) { var x = 1; f(x) }',
            '0 0 0',
        ],
        [
            'const in the body shadows a name outside',
            'const x = 1; function g() { const x = 2; f(x) } f(x)',
            '0 1 1 0',
        ],
        [
            'a named function expression',
            'const g = function x() { x() }; f(x)',
            '0 0 -',
        ],
        [
            'its param wins over its name',
            'const g = function x(x) { f(x) }',
            '- 1 1',
        ],
        ['method param', 'class A { m(x) { f(x) } } f(x)', '0 0 -'],
        ['setter param', 'const o = { set a(x) { f(x) } }; f(x)', '0 0 -'],
        [
            'var in a nested block',
            'function g() { if (c) { var x = 1 } f(x) } f(x)',
            '0 0 -',
        ],
        ['var in a loop at the top', 'for (var x = 0;;) {} f(x)', '0 0'],
        [
            'var in an arrow body',
            'const g = () => { var x = 1; f(x) }; f(x)',
            '0 0 -',
        ],

        // Blocks, loops, switch, catch
        ['block', '{ const x = 1; f(x) } f(x)', '0 0 -'],
        [
            'nested blocks',
            'let x = 1; { let x = 2; { let x = 3; f(x) } f(x) } f(x)',
            '0 1 2 2 1 0',
        ],
        ['for', 'for (let x = 0; x < 1; x++) f(x); f(x)', '0 0 0 0 -'],
        ['for shadows', 'const x = 1; for (let x = 0;;) f(x); f(x)', '0 1 1 0'],
        ['for of', 'for (const x of a) f(x); f(x)', '0 0 -'],
        [
            'for of reads its own name',
            'const x = 1; for (const x of x) f(x)',
            '0 1 1 1',
        ],
        ['for in', 'for (const x in a) f(x); f(x)', '0 0 -'],
        ['for of over a declared name', 'let x; for (x of a) f(x)', '0 0 0'],
        ['while body', 'while (x) { const x = 1; f(x) }', '- 1 1'],
        [
            'switch',
            'switch (a) { case 1: const x = 1; case x: f(x) } f(x)',
            '0 0 0 -',
        ],
        [
            'a switch reads its value outside',
            'const x = 1; switch (x) { case 1: const x = 2; f(x) }',
            '0 0 2 2',
        ],
        ['catch', 'try { f(x) } catch (x) { f(x) } f(x)', '- 1 1 -'],
        ['destructured catch', 'try {} catch ({ x }) { f(x) }', '0 0'],
        [
            'a block in catch shadows',
            'try {} catch (x) { { const x = 1; f(x) } f(x) }',
            '0 1 1 0',
        ],

        // Classes
        ['class', 'class x {} new x()', '0 0'],
        ['a class in a block', '{ class x {} f(x) } f(x)', '0 0 -'],
        [
            'a class expression',
            'const A = class x { m() { f(x) } }; f(x)',
            '0 0 -',
        ],
        [
            'static block',
            'class A { static { const x = 1; f(x) } } f(x)',
            '0 0 -',
        ],
        [
            'var in a static block',
            'class A { static { var x = 1 } static { f(x) } }',
            '0 -',
        ],
        [
            'static block shadows',
            'const x = 1; class A { static { const x = 2; f(x) } } f(x)',
            '0 1 1 0',
        ],
        [
            'parameter property',
            'class A { constructor(private x, a = x) { f(x) } } f(x)',
            '0 0 0 -',
        ],
        [
            'parameter property with a default',
            'class A { constructor(public x = 1) { f(x) } }',
            '0 0',
        ],
        [
            'a field value',
            'const x = 1; class A { x = x; m() { f(this.x, x) } }',
            '0 - 0 - 0',
        ],
        ['a computed member name', 'const x = 1; class A { [x]() {} }', '0 0'],
        ['a superclass', 'class x {} class A extends x {}', '0 0'],
        ['a decorator', 'const x = 1; @x class A { @x m() {} }', '0 0 0'],

        // TypeScript
        ['enum', 'enum x { A } f(x.A)', '0 0'],
        ['enum member', 'enum E { x = 1, B = x } f(x, E.x)', '0 0 - -'],
        [
            'enum members across bodies',
            'enum E { x = 1 } enum E { B = x }',
            '0 0',
        ],
        [
            'enum member shadows',
            'const x = 1; enum E { x = 2, B = x } f(x)',
            '0 1 1 0',
        ],
        ['namespace', 'namespace x { export const a = 1 } f(x.a)', '0 0'],
        [
            'a name in a namespace',
            'namespace N { const x = 1; f(x) } f(x)',
            '0 0 -',
        ],
        ['var in a namespace', 'namespace N { var x = 1; f(x) } f(x)', '0 0 -'],
        [
            'namespace shadows',
            'const x = 1; namespace N { const x = 2; f(x) } f(x)',
            '0 1 1 0',
        ],
        [
            'an export across bodies',
            'namespace N { export const x = 1 } namespace N { f(x) }',
            '0 0',
        ],
        [
            'a private name across bodies',
            'namespace N { const x = 1 } namespace N { f(x) }',
            '0 -',
        ],
        [
            'a nested namespace',
            'namespace A.B { const x = 1; f(x) } f(x)',
            '0 0 -',
        ],
        [
            'import =',
            'namespace N { export const q = 1 } import x = N.q; f(x)',
            '0 0',
        ],
        [
            'import = reads a namespace',
            'namespace x { export const q = 1 } import z = x.q',
            '0 0',
        ],
        ['declare const', 'declare const x: number; f(x)', '0 0'],
        ['declare function', 'declare function x(): void; f(x)', '0 0'],
        [
            'a global augmentation',
            'declare global { const x: number } f(x)',
            '0 -',
        ],
        [
            'a value in as',
            'const x = 1; f(x as number, x!, <number>x, x satisfies number)',
            '0 0 0 0 0',
        ],
        [
            'typeof in a type',
            'const x = 1; let a: typeof x, b: typeof x.y',
            '0 0 0',
        ],
        [
            'a type predicate',
            'function g(x): x is string { return f(x) }',
            '0 0 0',
        ],
        ['a class as a type', 'class x {} let a: x, b: x[]', '0 0 0'],
        ['an enum member as a type', 'enum x { A } let a: x.A', '0 0'],
        ['a value is no type', 'const x = 1; let a: x', '0 -'],
        [
            'a type alias is no value',
            'type x = number; f(x); let a: x',
            '- - -',
        ],
        [
            'a type shadows a class',
            'class x {} { type x = number; let a: x; f(x) }',
            '0 - - 0',
        ],
        [
            'a type parameter shadows a class',
            'class x {} function g<x>(a: x) { f(x) }',
            '0 - - 0',
        ],
        [
            'a method type parameter',
            'class x {} class A { m<x>(a: x) {} n(a: x) {} }',
            '0 - - 0',
        ],
        [
            'an interface type parameter',
            'class x {} interface I<x> { a: x } let b: x',
            '0 - - 0',
        ],
        [
            'a mapped type key',
            'class x {} type M = { [x in K]: x }; let b: x',
            '0 - - 0',
        ],
        [
            'infer',
            'class x {} type M = A extends (infer x)[] ? x : never; let b: x',
            '0 - - 0',
        ],
        [
            'a function type parameter',
            'const x = 1; type F = (x: number) => typeof x; f(x)',
            '0 1 1 0',
        ],
        [
            'a method signature parameter',
            'const x = 1; interface I { m(x: number): typeof x }',
            '0 1 1',
        ],
        [
            'a declared method parameter',
            'const x = 1; abstract class A { abstract m(x: number): typeof x }',
            '0 1 1',
        ],

        // Not names
        [
            'a property',
            'const x = 1; f(a.x, a[x], { x: 1 }, { x }, { [x]: 1 })',
            '0 - 0 - 0 0',
        ],
        ['a tuple label', 'const x = 1; let a: [x: number]', '0 -'],
        [
            'a property signature',
            'const x = 1; interface I { x: number }',
            '0 -',
        ],
        [
            'an import type',
            'const x = 1; let a: import("m").x, b: import("m").x.y',
            '0 - -',
        ],
        ['new.target', 'function g() { return new.target }', ''],
    ])('%s: %s', (_name, source, expected) => {
        expect(names(source)).toBe(expected);
    });
});
