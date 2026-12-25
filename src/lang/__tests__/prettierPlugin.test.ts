import type { Plugin } from 'prettier';
import * as prettier from 'prettier/standalone';
import * as prettierEstree from 'prettier/plugins/estree';
import * as prettierTypescript from 'prettier/plugins/typescript';
import { describe, expect, test } from 'vitest';
import {
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
    sameProgram,
} from '@shoreline/prettier-plugin';
import { formatDsl } from '../../lsp/__tests__/formatDsl';
import { parseShoreline } from '../parser';
import { GUIDE_EXAMPLES, MODULE_EXAMPLES, OTHER_EXAMPLES } from './docExamples';
import { COMMENT_SNIPPETS } from './formatComments';
import { SHORELINE_SNIPPETS } from './formatShoreline';
import { TYPESCRIPT_SNIPPETS } from './formatTypescript';

function fmt(
    source: string,
    options: Record<string, unknown> = {},
): Promise<string> {
    return prettier.format(source, {
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
        semi: false,
        tabWidth: 2,
        ...options,
    });
}

/** What Prettier's own TypeScript parser prints for the same options. */
function fmtTypescript(
    source: string,
    options: Record<string, unknown> = {},
): Promise<string> {
    return prettier.format(source, {
        semi: false,
        tabWidth: 2,
        ...options,
        parser: 'typescript',
        plugins: [prettierEstree as unknown as Plugin, prettierTypescript],
        singleQuote: true,
    });
}

const parse = (code: string) => parseShoreline(code, { cache: false });

function commentsIn(code: string): string[] {
    return parse(code)
        .comments.map(({ value }) => value.replace(/\s+/g, ' '))
        .sort();
}

/** Checks that `code` formats to the same patch, which formats to itself. */
async function expectRoundTrip(code: string): Promise<void> {
    const out = await fmt(code);
    const report = `${code}\n\n${out}`;
    expect(parse(out).recovered, report).toBe(false);
    expect(sameProgram(parse(code), parse(out)), report).toBe(true);
    expect(commentsIn(out), report).toEqual(commentsIn(code));
    const settled = await formatDsl(code);
    expect(await formatDsl(settled), report).toBe(settled);
}

describe('formatting leaves the same patch', () => {
    test.each([
        ['module', MODULE_EXAMPLES],
        ['other docs', OTHER_EXAMPLES],
        ['guide', GUIDE_EXAMPLES],
    ])('%s examples', async (_name, examples) => {
        const whole = examples.filter((code) => !parse(code).recovered);
        expect(whole).not.toEqual([]);
        for (const code of whole) {
            await expectRoundTrip(code);
        }
    });

    test.each(SHORELINE_SNIPPETS)('%s', expectRoundTrip);
});

describe('TypeScript prints as Prettier prints it', () => {
    test.each([...TYPESCRIPT_SNIPPETS, ...COMMENT_SNIPPETS])(
        '%s',
        async (code) => {
            const out = await fmt(code);
            expect(out).toBe(await fmtTypescript(code));
            expect(sameProgram(parse(code), parse(out))).toBe(true);
        },
    );
});

describe('track labels', () => {
    test.each([
        ['_S_kick$2: $saw(1)', 'S__kick$2: $saw(1)'],
        ['s_lead: $sine(2)', 'S_lead: $sine(2)'],
        ['s__pad: $saw(3)', 'S__pad: $saw(3)'],
        ['S__x$drums: $saw(1)', 'S__x$drums: $saw(1)'],
        ['_lead  :  $saw(1)', '_lead: $saw(1)'],
        ['lead$bus:$saw(1)', 'lead$bus: $saw(1)'],
    ])('%s prints its prefixes in order', async (code, want) => {
        expect(await fmt(code)).toBe(`${want}\n`);
    });

    test('a sequence keeps the brackets a track needs', async () => {
        expect(await fmt('lead: (a(), $saw(1))')).toBe(
            'lead: (a(), $saw(1))\n',
        );
    });

    test('a name written with an escape keeps it', async () => {
        expect(await fmt('a\\u0062:   $saw(1)')).toBe('a\\u0062: $saw(1)\n');
    });

    test('a label on several expressions is not made a track', async () => {
        expect(await fmt('a:   1,b\nz:   $saw(1)')).toBe(
            'a: 1, b\nz: $saw(1)\n',
        );
    });

    test.each([
        'lead: /* after */ $saw(1)',
        '/* before */ lead: $saw(1)',
        'lead: $saw(1) // trail',
        'lead: $saw(1) /* trail */',
        'lead: $saw(/* none */)',
    ])('%s keeps its comment in place', async (code) => {
        expect(await fmt(code)).toBe(`${code}\n`);
    });

    test('a comment on its own line under a label goes above it', async () => {
        expect(await fmt('lead:\n  // what plays\n  $saw(1)')).toBe(
            '// what plays\nlead: $saw(1)\n',
        );
    });

    test('a comment before the colon of a label stays there', async () => {
        expect(await fmt('lead /* why */ : $saw(1)')).toBe(
            'lead /* why */: $saw(1)\n',
        );
    });
});

describe('inline bindings', () => {
    test('a typed binding that is a statement keeps its brackets', async () => {
        expect(await fmt('a()\n;(b: T := 1)\nlead:   (c: T := 1)')).toBe(
            'a()\n;(b: T := 1)\nlead: (c: T := 1)\n',
        );
    });

    test('a value with a type keeps the comment before its colon', async () => {
        expect(await fmt('f(a /* c */ : T)')).toBe('f(a/* c */ : T)\n');
    });

    test('a value with a type and no binding stays as written', async () => {
        expect(await fmt('$sine(v: 5)\nz:   $saw(1)')).toBe(
            '$sine(v: 5)\nz: $saw(1)\n',
        );
    });

    test.each([
        ['lead:   $sine(seq:=$`c e g`)', 'lead: $sine(seq := $`c e g`)'],
        ["$sine(seq:Pattern:=$('c e'))", "$sine(seq: Pattern := $('c e'))"],
        ['$sine(1+(a:=2))', '$sine(1 + (a := 2))'],
        ['$mix([(a := $saw(1)),$sine(a)])', '$mix([a := $saw(1), $sine(a)])'],
        ['f({ gain: (g := 2) })', 'f({ gain: g := 2 })'],
        ["const s = 'a := b' // c := d", "const s = 'a := b' // c := d"],
    ])('%s prints as %s', async (code, want) => {
        expect(await fmt(code)).toBe(`${want}\n`);
    });

    test('a long binding breaks like an assignment', async () => {
        expect(
            await fmt("out: $sine(seq := $('c e g b')).amp(1)", {
                printWidth: 30,
            }),
        ).toBe("out: $sine(\n  seq := $('c e g b'),\n).amp(1)\n");
    });

    test('a typed binding prints its type and each comment once', async () => {
        expect(await fmt('f(a: Map</* key */ string, number> := 1)')).toBe(
            'f(a: Map</* key */ string, number> := 1)\n',
        );
    });

    test.each([
        'f(/* c */ a := 1)',
        'f(a := /* c */ 1)',
        'f(a /* c */ := 1)',
        'f(a := 1 /* c */)',
    ])('%s keeps its comment in place', async (code) => {
        expect(await fmt(code)).toBe(`${code}\n`);
    });
});

describe('the options a user sets', () => {
    test('semi puts a semicolon after each statement', async () => {
        const code = [
            'lead: $saw(1) // loud',
            'pad: (b: T := 1) /* c */',
            'a := 2',
        ].join('\n');
        expect(await fmt(code, { semi: true })).toBe(
            [
                'lead: $saw(1); // loud',
                'pad: (b: T := 1); /* c */',
                'a := 2;',
                '',
            ].join('\n'),
        );
    });

    test('printWidth sets where a chain breaks', async () => {
        const code = "lead: $saw('c3').lpf('800hz').plate().amp(2)";
        expect(await fmt(code, { printWidth: 60 })).toBe(`${code}\n`);
        expect(await fmt(code, { printWidth: 40 })).toBe(
            "lead: $saw('c3')\n  .lpf('800hz')\n  .plate()\n  .amp(2)\n",
        );
    });

    test.each([
        ['as-needed', "o = { 'a-b': 1, c: 2 }\n"],
        ['consistent', "o = { 'a-b': 1, 'c': 2 }\n"],
    ])('quoteProps %s', async (quoteProps, want) => {
        expect(await fmt("o = { 'a-b': 1, c: 2 }", { quoteProps })).toBe(want);
    });

    test.each([
        'abstract class A { abstract m(first: string, second: number): void }',
        'interface TrustedTypePolicyFactoryX extends lib.TrustedTypePolicyFactory {}',
        'class TrustedTypePolicyFactoryY implements lib.inner.TrustedTypePolicyFactory {}',
        'x = a /* 1 */ && /* 2 */ (b /* 3 */ && c)',
        'enum E { A, "b-c" }',
        'type A = { "b": 1; c: 2 }',
    ])(
        '%s prints as Prettier prints it, narrow and with semicolons',
        async (code) => {
            const options = {
                printWidth: 20,
                quoteProps: 'consistent',
                semi: true,
            };
            expect(await fmt(code, options)).toBe(
                await fmtTypescript(code, options),
            );
        },
    );
});
