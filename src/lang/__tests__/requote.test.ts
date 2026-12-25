import { describe, expect, test } from 'vitest';
import type { QuoteStyle } from '../../shared/ipcTypes';
import { requote, requoteMarkdown } from '../requote';

describe('requote', () => {
    test('quotes strings for each style and keeps the layout', () => {
        const code = `$hzToV(440)    // A4\n$note("C4")  // Middle C`;
        expect(requote(code, 'single')).toBe(
            `$hzToV(440)    // A4\n$note('C4')  // Middle C`,
        );
        expect(requote(code, 'double')).toBe(code);
        expect(requote(code, 'backtick')).toBe(
            '$hzToV(440)    // A4\n$note(`C4`)  // Middle C',
        );
    });

    test('keeps strings the grammar requires quoted', () => {
        const code = [
            `import a from "mod"`,
            `const o = { "a-b": 1, ["k"]: "v" }`,
            `function f() { 'use strict' }`,
        ].join('\n');
        expect(requote(code, 'backtick')).toBe(
            [
                `import a from 'mod'`,
                "const o = { 'a-b': 1, [`k`]: `v` }",
                `function f() { 'use strict' }`,
            ].join('\n'),
        );
    });

    test('picks the quote that needs fewer escapes', () => {
        expect(requote(`a = "it's"`, 'single')).toBe(`a = "it's"`);
        expect(requote(`a = 'say "hi"'`, 'double')).toBe(`a = 'say "hi"'`);
        expect(requote(`a = 'it\\'s'`, 'single')).toBe(`a = "it's"`);
    });

    test('keeps every escape but the quotes it changes', () => {
        expect(requote(`a = "it\\'s"`, 'single')).toBe(`a = "it\\'s"`);
        expect(requote(`a = '\\$x \\a \\8'`, 'double')).toBe(
            `a = "\\$x \\a \\8"`,
        );
    });

    test('quotes a directive only when it holds no quotes', () => {
        expect(requote(`'C4'   // Middle C`, 'double')).toBe(
            `"C4"   // Middle C`,
        );
        expect(requote(`"C4"`, 'backtick')).toBe(`'C4'`);
        expect(requote(`"it's"`, 'single')).toBe(`"it's"`);
        expect(requote(`'it\\'s'`, 'single')).toBe(`'it\\'s'`);
        expect(requote(`'it\\'s'\nf()`, 'double')).toBe(`'it\\'s'\nf()`);
    });

    test('keeps a bare string statement quoted in backtick mode', () => {
        expect(requote(`f()\n'x'`, 'backtick')).toBe(`f()\n'x'`);
    });

    test('leaves unterminated literals as written', () => {
        expect(requote(`a = 'c4 e4`, 'double')).toBe(`a = 'c4 e4`);
        expect(requote('a = `c4 e4', 'single')).toBe('a = `c4 e4');
    });

    test('keeps a template with an octal-like escape', () => {
        expect(requote('a = `\\1`', 'single')).toBe('a = `\\1`');
        expect(requote('a = `\\\\1`', 'single')).toBe(`a = '\\\\1'`);
    });

    test('turns plain template literals into strings outside backtick mode', () => {
        expect(requote('a = `c4 e4`', 'single')).toBe(`a = 'c4 e4'`);
        const kept = ['a = `c4 ${n}`', 'b = `c4\ne4`', 'c = $`c4 e4`'].join(
            '\n',
        );
        expect(requote(kept, 'double')).toBe(kept);
    });

    test('changes both strings of a case label and its body', () => {
        expect(
            requote(
                `switch ("a") { case "b": f("c"); default: f("d") }`,
                'backtick',
            ),
        ).toBe('switch (`a`) { case `b`: f(`c`); default: f(`d`) }');
        expect(requote('switch (x) { case "b": f("c") }', 'single')).toBe(
            `switch (x) { case 'b': f('c') }`,
        );
    });

    test.each<[QuoteStyle, string]>([
        ['single', "lead: 'a'"],
        ['double', 'lead: "a"'],
        ['backtick', "lead: 'a'"],
    ])('a track that is a string stays quoted in %s quotes', (quotes, want) => {
        expect(requote('lead: "a"', quotes)).toBe(want);
        expect(requote("lead: 'a'", quotes)).toBe(want);
        expect(requote('lead: `a`', quotes)).toBe('lead: `a`');
    });

    test.each([
        ['type A = "a" | "b"', "type A = 'a' | 'b'"],
        ['type A = `a`', 'type A = `a`'],
        ['export * from "m"', "export * from 'm'"],
        [
            'import a from "m" with { type: "json" }',
            "import a from 'm' with { type: 'json' }",
        ],
        ['let a: import("m").B', "let a: import('m').B"],
        ['import a = require("m")', "import a = require('m')"],
        ['const a = import("m")', "const a = import('m')"],
        ['declare module "m" {}', "declare module 'm' {}"],
        ['const a = { get "b-c"() {} }', "const a = { get 'b-c'() {} }"],
        ['enum E { "a-b" = "c" }', "enum E { 'a-b' = `c` }"],
    ])('%s in backtick quotes is %s', (code, want) => {
        expect(requote(code, 'backtick')).toBe(want);
    });

    test.each([
        // Text, then the same text in single, double and backtick quotes.
        ['"a"', "'a'", '"a"', '`a`'],
        [`"'"`, `"'"`, `"'"`, "`'`"],
        [`'"'`, `'"'`, `'"'`, '`"`'],
        [`'\\'"'`, `'\\'"'`, `"'\\""`, '`\'"`'],
        ['`\'"`', `'\\'"'`, `"'\\""`, '`\'"`'],
        ["`''\"`", `"''\\""`, `"''\\""`, "`''\"`"],
        ["'`'", "'`'", '"`"', '`\\``'],
        ['`\\``', "'`'", '"`"', '`\\``'],
        ["'${'", "'${'", '"${"', '`\\${`'],
        ['`\\${`', "'${'", '"${"', '`\\${`'],
        ["'\\\\'", "'\\\\'", '"\\\\"', '`\\\\`'],
        ["'\\n'", "'\\n'", '"\\n"', '`\\n`'],
        ["'\\q'", "'\\q'", '"\\q"', '`\\q`'],
    ])('f(%s)', (text, single, double, backtick) => {
        expect(requote(`f(${text})`, 'single')).toBe(`f(${single})`);
        expect(requote(`f(${text})`, 'double')).toBe(`f(${double})`);
        expect(requote(`f(${text})`, 'backtick')).toBe(`f(${backtick})`);
    });
});

describe('requoteMarkdown', () => {
    test('requotes JavaScript code blocks only', () => {
        const markdown = [
            "Takes `'c4'`.",
            '```typescript',
            "f(x: 'a'): void",
            '```',
            '```js',
            "out: $sine('a3')",
            '```',
            '```javascript',
            "bass: $saw('a1')",
            '```',
        ].join('\n');
        expect(requoteMarkdown(markdown, 'backtick')).toBe(
            markdown
                .replace("out: $sine('a3')", 'out: $sine(`a3`)')
                .replace("bass: $saw('a1')", 'bass: $saw(`a1`)'),
        );
    });

    test('an empty code block ends at its own fence', () => {
        const markdown = ['```js', '```', "Use `'c4'` here."].join('\n');
        expect(requoteMarkdown(markdown, 'double')).toBe(markdown);
    });
});
