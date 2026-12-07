import { refusesRename, renames, taken } from './renameHarness';
import { startClient } from './sharedClient';

startClient();

renames('a type', [
    [
        'that is declared',
        'type V| = number\nconst v: V = 1',
        'W',
        'type W = number\nconst v: W = 1',
    ],
    [
        'that is a parameter, as that of another function',
        'const f = <T|>(x: T) => x\nconst g = <U>(x: U) => x',
        'U',
        'const f = <U>(x: U) => x\nconst g = <U>(x: U) => x',
    ],
    [
        'that a := value expects',
        'type K| = { a: number }\nconst g = (c: K) => 1\nlead: $saw(g(x := { a: 1 }))',
        'Shape',
        'type Shape = { a: number }\nconst g = (c: Shape) => 1\nlead: $saw(g(x := { a: 1 }))',
    ],
]);

renames('a member', [
    [
        'that is private',
        'class A { #p| = 1; m() { return this.#p } }',
        '#q',
        'class A { #q = 1; m() { return this.#q } }',
    ],
    [
        'in quotes',
        "const o = { 'my| a': 1 }\n$saw(o['my a'])",
        'your a',
        "const o = { 'your a': 1 }\n$saw(o['your a'])",
    ],
    [
        'in quotes, beside one without',
        "const o = { 'a|': 1, c: 2 }\n$saw(o['a'])",
        'b',
        "const o = { 'b': 1, c: 2 }\n$saw(o['b'])",
    ],
    [
        'as a variable',
        'const o = { a|: 1 }\nconst b = 2',
        'b',
        'const o = { b: 1 }\nconst b = 2',
    ],
    [
        'as a keyword',
        'const o = { a|: 1 }\n$saw(o.a)',
        'let',
        'const o = { let: 1 }\n$saw(o.let)',
    ],
    [
        'that a constructor declares',
        'class A { constructor(public a|: number) {} b() { return this.a } }',
        'c',
        'class A { constructor(public c: number) {} b() { return this.c } }',
    ],
    [
        'that is static, as one that is not',
        'class A { static a| = 1; b = 2 }\n$saw(A.a)',
        'b',
        'class A { static b = 1; b = 2 }\n$saw(A.b)',
    ],
    [
        'that is private, as that of another class',
        'class A { #a| = 1; m() { return this.#a } }\nclass B extends A { #b = 2 }',
        '#b',
        'class A { #b = 1; m() { return this.#b } }\nclass B extends A { #b = 2 }',
    ],
    [
        'that a class takes over',
        'class A { a() { return 1 } }\nclass B extends A { a|() { return 2 } }',
        'b',
        'class A { b() { return 1 } }\nclass B extends A { b() { return 2 } }',
    ],
]);

refusesRename('a type whose name is taken', [
    ['by a type', 'type A| = 1\ntype B = 2', 'B', taken('B')],
    ['by a type of the DSL', 'type A| = 1', 'Signal', taken('Signal')],
    ["by JavaScript's", 'interface A| { n: 1 }', 'Map', taken('Map')],
    ['by a class', 'class A| {}\nclass B {}', 'B', taken('B')],
    [
        'by another parameter',
        'const f = <T|, U>(x: T, y: U) => x',
        'U',
        taken('U'),
    ],
    [
        'by TypeScript',
        'type A| = number\nconst f = (x: string, y: A) => x',
        'string',
        "string cannot be used here: Type alias name cannot be 'string'.",
    ],
    [
        'by TypeScript, for a parameter',
        'const f = <T|>(x: T) => x',
        'string',
        "string cannot be used here: Type parameter name cannot be 'string'.",
    ],
]);

refusesRename('a member whose name is taken', [
    ['in an object', 'const o = { a|: 1, b: 2 }', 'b', taken('b')],
    ['in a class', 'class A { a| = 1; b() {} }', 'b', taken('b')],
    ['in an interface', 'interface A { a|: 1; b: 2 }', 'b', taken('b')],
    ['in an enum', 'enum E { A|, B }', 'B', taken('B')],
    ['by a private member', 'class A { #a| = 1; #b = 2 }', '#b', taken('#b')],
    [
        'by a private member, for a static one',
        'class A { static #a| = 1; #b = 2 }',
        '#b',
        taken('#b'),
    ],
    [
        "for a constructor's",
        'class A { b = 1; constructor(public a|: number) {} }',
        'b',
        taken('b'),
    ],
    [
        "by a constructor's",
        'class A { b|() {} constructor(public a: number, public c = 1) {} }',
        'c',
        taken('c'),
    ],
    [
        'in a class made from its own',
        'class A { a|() {} }\nclass B extends A { b() {} }\nnew B().a()',
        'b',
        taken('b'),
    ],
    [
        'in the class its own is made from',
        'const A = class { a() {} }\nclass B extends A { b|() {} }',
        'a',
        taken('a'),
    ],
    [
        'by every object',
        'const o = { a|: 1 }\n$saw(o.a)',
        '__proto__',
        '__proto__ cannot name a member: every object has one of its own',
    ],
    [
        'by every object, in quotes',
        "const o = { 'a|': 1 }",
        '__proto__',
        '__proto__ cannot name a member: every object has one of its own',
    ],
    [
        'by every class',
        'class A { a|() { return 1 } }\nnew A().a()',
        'constructor',
        'constructor cannot name a member: every object has one of its own',
    ],
]);

refusesRename('a member in quotes whose name is taken', [
    [
        'of one word',
        "const o = { 'a|': 1, b: 2 }\n$saw(o['a'])",
        'b',
        taken('b'),
    ],
    [
        'of two words',
        "const o = { 'my| a': 1, 'your a': 2 }",
        'your a',
        taken('your a'),
    ],
    ['in an interface', "interface I { 'a|': 1; 'b': 2 }", 'b', taken('b')],
    [
        'for a method of an interface',
        "interface I { 'a|'(): 1; b(): 2 }",
        'b',
        taken('b'),
    ],
    [
        'by one in quotes, for one without',
        "const o = { a|: 1, 'b': 2 }",
        'b',
        taken('b'),
    ],
    ['in brackets', 'const o = { ["a|"]: 1, b: 2 }', 'b', taken('b')],
    ['by one in backticks', 'const o = { a|: 1, [`b`]: 2 }', 'b', taken('b')],
]);

refusesRename('a member that cannot be written', [
    [
        'without quotes',
        'const o = { a|: 1 }',
        'a-b',
        'a-b is not a name. A name is one word that does not start with a digit',
    ],
    [
        'in its quotes',
        "const o = { 'my| a': 1 }",
        "it's",
        "it's cannot be used here: Unexpected token",
    ],
]);

refusesRename('a member another type has to have', [
    [
        'in one place',
        'const o = { a|: 1 }\nconst p: { a: number } = o',
        'b',
        "b cannot be used here: Property 'a' is missing in type '{ b: number; }' but required in type '{ a: number; }'.",
    ],
    [
        'in a place that has no error when another has one less',
        'const o = { foo|: 1 }\nconst a: { foo: 1 | 2 } = o\nconst b: { bar: 1 | 2 } = o',
        'bar',
        "bar cannot be used here: Property 'foo' is missing in type '{ bar: number; }' but required in type '{ foo: 1 | 2; }'.",
    ],
]);
