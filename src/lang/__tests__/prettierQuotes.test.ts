import { describe, expect, test } from 'vitest';
import { formatDsl } from '../../lsp/__tests__/formatDsl';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { QuoteStyle } from '../../shared/ipcTypes';

function format(code: string, quotes?: QuoteStyle): Promise<string> {
    return formatDsl(code, { quotes });
}

describe('the quotes a user sets', () => {
    test.each<[QuoteStyle | undefined, string]>([
        [undefined, "f('x', 'y', $`c e g`)"],
        ['single', "f('x', 'y', $`c e g`)"],
        ['double', 'f("x", "y", $`c e g`)'],
        ['backtick', 'f(`x`, `y`, $`c e g`)'],
    ])('%s: every string but a pattern has them', async (quotes, want) => {
        expect(await format('f("x", `y`, $`c e g`)', quotes)).toBe(want);
    });

    test('quotes decides over a raw singleQuote', () => {
        expect(resolvePrettierOptions({ singleQuote: false })).toMatchObject({
            quotes: 'double',
            singleQuote: false,
        });
        expect(
            resolvePrettierOptions({ quotes: 'backtick', singleQuote: false }),
        ).toMatchObject({ quotes: 'backtick', singleQuote: true });
    });

    test('keeps strings the grammar requires quoted', async () => {
        const code = [
            `import a from 'mod'`,
            `export { a as 'b' } from 'mod'`,
            `const o = { 'a-b': 1, ['k']: 'v' }`,
            `class C { 'm-n'() {} }`,
            `function f() { 'use strict' }`,
        ].join('\n');
        expect(await format(code, 'backtick')).toBe(
            [
                `import a from 'mod'`,
                `export { a as 'b' } from 'mod'`,
                "const o = { 'a-b': 1, [`k`]: `v` }",
                `class C {`,
                `  'm-n'() {}`,
                `}`,
                `function f() {`,
                `  'use strict'`,
                `}`,
            ].join('\n'),
        );
    });

    test('keeps comments in place', async () => {
        expect(
            await format(`// lead\n$cycle('c4') // trail\n`, 'backtick'),
        ).toBe('// lead\n$cycle(`c4`) // trail\n');
    });
});

describe('template literals in single or double mode', () => {
    test('re-escape quotes and drop backtick-only escapes', async () => {
        expect(await format("const a = `it's \\` \\${x}`")).toBe(
            `const a = "it's \` \${x}"`,
        );
        expect(await format('const a = `say "hi"`')).toBe(
            `const a = 'say "hi"'`,
        );
        expect(await format("const a = `'a' \"b' `")).toBe(
            String.raw`const a = "'a' \"b' "`,
        );
        expect(await format('const a = `\'"`')).toBe(
            String.raw`const a = '\'"'`,
        );
        expect(await format('const a = `tab\\there`')).toBe(
            `const a = 'tab\\there'`,
        );
    });

    test('stay template literals when they interpolate, span lines or are tagged', async () => {
        const code = [
            'const a = `c4 ${n}`',
            'const b = `c4\ne4`',
            'const c = String.raw`c4`',
            'const d = $`c4 e4`',
        ].join('\n');
        expect(await format(code)).toBe(code);
    });

    test('stay template literals standing alone as a statement', async () => {
        expect(await format('function f() {\n  `use strict`\n}')).toBe(
            'function f() {\n  ;`use strict`\n}',
        );
    });
});

describe('strings in backtick mode', () => {
    test.each([
        ["a = 'a `b` ${c} $d'", 'a = `a \\`b\\` \\${c} $d`'],
        [`a = 'it\\'s \\"q\\" \\n \\\\ \\0'`, 'a = `it\'s "q" \\n \\\\ \\0`'],
        ["a = '\\01'", "a = '\\01'"],
        ["a = '\\8'", "a = '\\8'"],
    ])('%s prints as %s', async (code, want) => {
        expect(await format(code, 'backtick')).toBe(want);
    });
});
