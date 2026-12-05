import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { TextEdit } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import type * as Prettier from 'prettier/standalone';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { PrettierConfig } from '../../shared/ipcTypes';
import { formatChangedStatements } from '../formatting';
import type { FormatStatementResult } from '../protocol';
import { applyEdits } from './lspTestHarness';
import { client, startClient } from './sharedClient';

const printed = vi.hoisted(() => ({
    instead: (_source: string): string | null => null,
}));

vi.mock('prettier/standalone', async (importOriginal) => {
    const prettier = await importOriginal<typeof Prettier>();
    return {
        ...prettier,
        format: async (...args: Parameters<typeof prettier.format>) =>
            printed.instead(args[0]) ?? prettier.format(...args),
    };
});

let opened = 0;

startClient();

async function formatEdits(
    source: string,
    config?: PrettierConfig,
): Promise<TextEdit[]> {
    client.server.updateSettings(resolvePrettierOptions(config));
    const uri = `file:///patch-format-${opened++}.sl`;
    client.open(uri, source);
    const edits = await client.request<TextEdit[]>('textDocument/formatting', {
        options: { insertSpaces: true, tabSize: 4 },
        textDocument: { uri },
    });
    client.close(uri);
    return edits;
}

async function format(
    source: string,
    config?: PrettierConfig,
): Promise<string> {
    return applyEdits(source, await formatEdits(source, config));
}

describe('Format Document', () => {
    test('prints a patch with the Shoreline plugin', async () => {
        expect(await format('_S_kick:   $saw(seq:=$`c e`).amp( seq )\n')).toBe(
            'S__kick: $saw(seq := $`c e`).amp(seq)\n',
        );
    });

    test('a patch that does not parse stays as it is', async () => {
        expect(await formatEdits('a:   $saw(1)\nb: $saw(\n')).toEqual([]);
    });

    test('a formatted patch needs no edits', async () => {
        expect(await formatEdits("out: $saw('c3')\n")).toEqual([]);
    });

    test('edits only the lines that change', async () => {
        const source = 'a:   $saw(1)\n\nb: $saw(2)\n\nc:   $saw(3)\n';
        const edits = await formatEdits(source);
        expect(edits.map(({ range }) => range.start.line)).toEqual([0, 4]);
        expect(edits.map(({ range }) => range.end.line)).toEqual([0, 4]);
        expect(applyEdits(source, edits)).toBe(
            'a: $saw(1)\n\nb: $saw(2)\n\nc: $saw(3)\n',
        );
    });

    test.each([
        ['a:   $saw(1)', 'a: $saw(1)'],
        ['a:   $saw(1)\n', 'a: $saw(1)\n'],
        ['a:   $saw(1)\n\n\n', 'a: $saw(1)\n'],
        ['a:   $saw(1)\r\n', 'a: $saw(1)\r\n'],
        ['', ''],
        ['// only', '// only'],
    ])('%j keeps its last line break, or has none', async (source, want) => {
        expect(await format(source)).toBe(want);
    });

    test('CRLF line breaks stay CRLF', async () => {
        expect(await format('a:   $saw(1)\r\nf( {\r\n  b: 1 })\r\n')).toBe(
            'a: $saw(1)\r\nf({\r\n  b: 1,\r\n})\r\n',
        );
    });
});

describe("Format Document follows the user's Prettier options", () => {
    test.each([
        [
            'tabWidth, not the tab size of the request',
            { tabWidth: 3 },
            'if (a) { b() }\n',
            'if (a) {\n   b()\n}\n',
        ],
        ['semi', { semi: true }, 'a()\n', 'a();\n'],
        [
            'quotes over singleQuote',
            { quotes: 'backtick' as const, singleQuote: false },
            "f({ 'a-b': 'c' })\n",
            "f({ 'a-b': `c` })\n",
        ],
        [
            'no options',
            {},
            "out: $saw('c3').lpf('800hz').delay('1/8', {feedback: 3}).wet(2).plate().wet(1)\n",
            "out: $saw('c3')\n  .lpf('800hz')\n  .delay('1/8', { feedback: 3 }).wet(2)\n  .plate().wet(1)\n",
        ],
    ])('%s', async (_name, config, source, want) => {
        expect(await format(source, config)).toBe(want);
    });
});

test('a chain that Prettier prints another way the second time is settled', async () => {
    const settled =
        "lead: $saw('c4').lpf('c6').track({\n  gain: 4,\n  pan: -2,\n  spread: 3,\n})\n";
    expect(
        await format(
            "lead: $saw('c4').lpf('c6').track({ gain: 4, pan: -2, spread: 3 })\n",
            { printWidth: 40 },
        ),
    ).toBe(settled);
    expect(await format(settled, { printWidth: 40 })).toBe(settled);
});

describe.each([
    ['does not parse', 'wrong("\n'],
    ['is another program', 'wrong(2)\n'],
])('output that %s', (_name, output) => {
    beforeAll(() => {
        printed.instead = (source) =>
            source.includes('wrong( 1 )') ? output : null;
    });

    afterAll(() => {
        printed.instead = () => null;
    });

    test('is dropped', async () => {
        expect(await format('a:   $saw(1)\nwrong( 1 )\n')).toBe(
            'a:   $saw(1)\nwrong( 1 )\n',
        );
    });

    test('leaves the other statements formatted', async () => {
        const text = 'a( 1 )\nwrong( 1 )\nc( 1 )\n';
        expect(
            await formatChangedStatements(
                text,
                [{ end: text.length, start: 0 }],
                resolvePrettierOptions(),
            ),
        ).toBe('a(1)\nwrong( 1 )\nc(1)\n');
    });
});

describe('shoreline/formatStatement', () => {
    /** `source` with the statement at `|` formatted. */
    async function formatAt(
        marked: string,
        versionOff = 0,
    ): Promise<string | null> {
        client.server.updateSettings(resolvePrettierOptions());
        const offset = marked.indexOf('|');
        const source = marked.slice(0, offset) + marked.slice(offset + 1);
        const uri = `file:///patch-statement-${opened++}.sl`;
        client.open(uri, source, 3);
        const position = new LineIndex(source).positionAt(offset);
        const result = await client.request<FormatStatementResult | null>(
            'shoreline/formatStatement',
            {
                position,
                textDocument: { uri, version: 3 + versionOff },
            },
        );
        client.close(uri);
        if (!result) {
            return null;
        }
        expect(result.version).toBe(3);
        return applyEdits(source, result.edits);
    }

    test('formats the statement and nothing else', async () => {
        expect(
            await formatAt('a:   $saw(1)\nb:   $saw(|2)\nc:   $saw(3)\n'),
        ).toBe('a:   $saw(1)\nb: $saw(2)\nc:   $saw(3)\n');
    });

    test('formats it while another statement does not parse', async () => {
        expect(await formatAt('a:   $saw(|1)\nb: $saw(\n')).toBe(
            'a: $saw(1)\nb: $saw(\n',
        );
    });

    test('a statement that does not parse stays as it is', async () => {
        expect(await formatAt('a:   $saw(1)\nb:   $saw(|\n')).toBe(
            'a:   $saw(1)\nb:   $saw(\n',
        );
    });

    test('a newer version of the text gets no edits', async () => {
        expect(await formatAt('a:   $saw(|1)\n', -1)).toBeNull();
    });
});
