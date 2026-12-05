import { expect, test } from 'vitest';
import { parseShoreline } from '../parser';
import { sameProgram } from '../sameProgram';

const same = (a: string, b: string) =>
    sameProgram(parseShoreline(a), parseShoreline(b));

test.each([
    ['spacing', 'lead:$saw( 1 )', 'lead: $saw(1);'],
    ['quotes', `f("it's")`, "f(`it's`)"],
    ['a key with and without quotes', "x = { 'a': 1 }", 'x = { a: 1 }'],
    ['brackets', 'x = (1)', 'x = 1'],
    ['brackets in a type', 'type A = (B)', 'type A = B'],
    ['the order of a label prefix', '_S_kick: $saw(1)', 'S__kick: $saw(1)'],
    ['a numeral', 'x = 0XFF', 'x = 0xff'],
    ['a leading bar', 'type A = | B', 'type A = B'],
    ['the indent of a comment', '/*\n  * a\n */ x', '/*\n * a\n */\nx'],
    [
        'the brackets of a decorator',
        'class A { @(a.b()) c }',
        'class A { @a.b() c }',
    ],
    ['the brackets of a cast arrow', 'x = <A>((() => 1))', 'x = <A>(() => 1)'],
    ['the order of regex flags', 'x = /a/ig', 'x = /a/gi'],
    ['a line break', 'class A extends B<C> {}', 'class A extends B<C>\n{}'],
])('%s leaves the program the same', (_name, a, b) => {
    expect(same(a, b)).toBe(true);
});

test.each([
    ['an enum member', 'enum E { A, B }', 'enum E { A }'],
    ['a type parameter', 'class A { f<T>() {} }', 'class A { f() {} }'],
    ['const before enum', 'const enum E { A }', 'enum E { A }'],
    ['abstract', 'abstract class A { abstract x }', 'abstract class A { x }'],
    [
        'a keyword the tree has no node for',
        'declare module A {}',
        'declare namespace A {}',
    ],
    ['a cast of an arrow', 'x = <A>(() => 1)', 'x = <A,>() => 1'],
    [
        'a cast of an async arrow',
        'x = <A>(async (b) => 1)',
        'x = async <A,>(b) => 1',
    ],
    [
        'a cast of an arrow without brackets',
        'x = <A>(b => 1)',
        'x = <A,>(b) => 1',
    ],
    ['a label on several expressions', 'a: 1, b', 'a: (1, b)'],
    ['an argument', 'f(1, 2)', 'f(1)'],
    ['the name of a track', 'a: $saw(1)', 'b: $saw(1)'],
    ['mute', '_a: $saw(1)', 'a: $saw(1)'],
    ['a comment', '/* a */ x', 'x'],
    ['a second copy of a comment', '/* a */ x', '/* a */ /* a */ x'],
    ['a string', "f('a')", "f('b')"],
    ['a big number', 'x = 1n', 'x = 2n'],
    ['a string for a number', "f('1')", 'f(1)'],
    ['grouping', '(a + b) * c', 'a + b * c'],
    ['a template tag', 'f($`a`)', 'f(`a`)'],
    ['a binding', 'f(a := 1)', 'f(a = 1)'],
])('%s is part of the program', (_name, a, b) => {
    expect(same(a, b)).toBe(false);
});

test('patches nested too deeply to tell are not the same', () => {
    const deep = `lead: $sine(1)${'.gain(1)'.repeat(50_000)}`;
    expect(same(deep, deep)).toBe(false);
});

test.each([
    ['inside a call', "$saw('a|3').track(/gain: 2 })"],
    ['at the end of a line', 'const r = /abc'],
])('an unfinished regex %s reads as its text', (_name, text) => {
    expect(same(text, text)).toBe(true);
    expect(same(text, text.replace('a', 'b'))).toBe(false);
});
