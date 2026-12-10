import { refusesRename, renames } from './renameHarness';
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
        'to a keyword, beside a shorthand that reads it',
        'const o = { g|: 1 }\nconst { g } = o\n$saw(g)',
        'default',
        'const o = { default: 1 }\nconst { default: g } = o\n$saw(g)',
    ],
    [
        'to a keyword, from a shorthand',
        'const g = 1\nconst o = { g }\n$saw(o.g|)',
        'default',
        'const g = 1\nconst o = { default: g }\n$saw(o.default)',
    ],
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

refusesRename('a member that cannot be written', [
    [
        'without quotes',
        'const o = { a|: 1 }',
        'a-b',
        'a-b is not a name. A name is one word that does not start with a digit',
    ],
]);
