import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { SpanMapFeature } from 'typescript-7/ast';
import type {
    CompletionList,
    DocumentSymbol,
    Hover,
    Location,
    Position,
} from 'vscode-languageserver-protocol';
import { DOCS_EXAMPLE_ROOT } from '../../shared/languageTooling';
import { toPatchRange, type OpenDocumentState } from '../documentStore';
import { client, startClient } from './sharedClient';

/** The documents open in tsc, by what the server sent it. */
const inTsc = new Set<string>();
let mostExamples = 0;

const isExample = (uri: string) => uri.includes('/docs/');
const examplesInTsc = () => [...inTsc].filter(isExample).length;

startClient();

beforeAll(() => {
    const { bridge } = client.server;
    const closeOverlay = bridge.closeOverlay.bind(bridge);
    const syncOverlay = bridge.syncOverlay.bind(bridge);
    vi.spyOn(bridge, 'syncOverlay').mockImplementation((uri, ...rest) => {
        inTsc.add(uri);
        mostExamples = Math.max(mostExamples, examplesInTsc());
        return syncOverlay(uri, ...rest);
    });
    vi.spyOn(bridge, 'closeOverlay').mockImplementation((uri) => {
        inTsc.delete(uri);
        return closeOverlay(uri);
    });
});

beforeEach(() => {
    mostExamples = 0;
});

const store = () => client.server['docs'];

function stateOf(uri: string): OpenDocumentState {
    return store().get(uri)!;
}

const exampleUri = (i: number) => `${DOCS_EXAMPLE_ROOT}ex-${i}.sl`;

function hoverAt(uri: string, position: Position): Promise<Hover | null> {
    return client.request('textDocument/hover', {
        position,
        textDocument: { uri },
    });
}

/** Hovers `$saw` in an example. */
function hoverExample(i: number): Promise<Hover | null> {
    return hoverAt(exampleUri(i), { character: 7, line: 0 });
}

function openExamples(count: number): void {
    for (let i = 0; i < count; i++) {
        client.open(
            exampleUri(i),
            `kick: $saw(${110 + i}).nope()\nconst docsOnly${i} = 1`,
        );
    }
}

function closeExamples(count: number): void {
    for (let i = 0; i < count; i++) {
        client.close(exampleUri(i));
    }
}

test('a docs example is not opened in tsc to be checked', async () => {
    openExamples(1);
    expect(await client.diagnostics(exampleUri(0))).toEqual([]);
    expect(examplesInTsc()).toBe(0);
    closeExamples(1);
});

test('a patch does not see the names of a docs example', async () => {
    const uri = 'file:///patch-beside-examples.sl';
    client.open(
        uri,
        'const tone = 1\nconst docsOnly0 = tone\nkick: $saw(docsOnly0)',
    );
    openExamples(2);
    await hoverExample(1);
    expect(await client.diagnostics(uri)).toEqual([]);
    const references = await client.request<Location[]>(
        'textDocument/references',
        {
            context: { includeDeclaration: true },
            position: { character: 7, line: 1 },
            textDocument: { uri },
        },
    );
    expect(references.map((r) => r.uri)).toEqual([uri, uri]);
    const { items } = await client.request<CompletionList>(
        'textDocument/completion',
        { position: { character: 6, line: 2 }, textDocument: { uri } },
    );
    expect(
        items
            .map(({ label }) => label)
            .filter((label) => label.startsWith('docsOnly')),
    ).toEqual(['docsOnly0']);
    closeExamples(2);
    client.close(uri);
});

test('at most 16 docs examples are open in tsc', async () => {
    openExamples(20);
    for (let i = 0; i < 20; i++) {
        expect(await hoverExample(i), `example ${i}`).not.toBeNull();
    }
    expect(mostExamples).toBe(16);
    closeExamples(20);
});

test('a docs example that closes is closed in tsc', async () => {
    openExamples(2);
    await hoverExample(0);
    await hoverExample(1);
    expect(examplesInTsc()).toBe(2);
    closeExamples(2);
    expect(examplesInTsc()).toBe(0);
});

test('a docs example that changes is hovered as it is now', async () => {
    openExamples(1);
    const uri = exampleUri(0);
    const hoverValue = () =>
        hoverAt(uri, { character: 7, line: 1 }).then(
            (hover) => (hover!.contents as { value: string }).value,
        );
    expect(await hoverValue()).toContain('const docsOnly0: 1');
    client.change(uri, "kick: $saw(110).nope()\nconst docsOnly0 = 'a'", 2);
    expect(await hoverValue()).toContain('const docsOnly0: "a"');
    closeExamples(1);
});

test('an example with a running request stays open in tsc', async () => {
    openExamples(40);
    const hovers = await Promise.all(
        Array.from({ length: 40 }, (_, i) => hoverExample(i)),
    );
    expect(hovers).not.toContain(null);
    expect(examplesInTsc()).toBe(16);
    closeExamples(40);
});

test('the example used least recently closes first', async () => {
    openExamples(17);
    for (let i = 0; i < 16; i++) {
        await hoverExample(i);
    }
    await hoverExample(0);
    await hoverExample(16);
    expect(inTsc).toContain(stateOf(exampleUri(0)).virtualUri);
    expect(inTsc).not.toContain(stateOf(exampleUri(1)).virtualUri);
    closeExamples(17);
});

test('a docs example answers hover and definition', async () => {
    openExamples(1);
    const textDocument = { uri: exampleUri(0) };
    const position = { character: 7, line: 0 };
    expect(await hoverExample(0)).toMatchObject({
        contents: { value: expect.stringContaining('$saw') },
    });
    expect(
        await client.request('textDocument/definition', {
            position,
            textDocument,
        }),
    ).not.toEqual([]);
    closeExamples(1);
});

test('a docs example has no diagnostics, though it does not parse', async () => {
    const uri = exampleUri(0);
    client.open(uri, 'const = nope');
    expect(await client.diagnostics(uri)).toEqual([]);
    client.close(uri);
});

test.each([
    'codeAction',
    'completion',
    'documentHighlight',
    'documentSymbol',
    'formatting',
    'prepareRename',
    'references',
    'signatureHelp',
])('a docs example answers %s with null', async (method) => {
    openExamples(1);
    expect(
        await client.request(`textDocument/${method}`, {
            context: { diagnostics: [] },
            position: { character: 7, line: 0 },
            range: {
                end: { character: 10, line: 0 },
                start: { character: 6, line: 0 },
            },
            textDocument: { uri: exampleUri(0) },
        }),
    ).toBeNull();
    closeExamples(1);
});

test.each([
    'file:///Users/me/shoreline-docs/mine.sl',
    'file:///Users/me/shoreline-docs/examples/mine.sl',
    'file:///Users/me/shoreline-docs-examples/mine.sl',
    'file:///shoreline-docs/mine.sl',
])('%s is a patch', async (uri) => {
    client.open(uri, 'kick: $saw(1).nope()');
    expect(await client.diagnostics(uri)).toMatchObject([{ code: 2339 }]);
    client.close(uri);
});

const uri = 'file:///patch-store.sl';

/** Opens `text`, at version 1. */
function openPatch(text: string): void {
    client.open(uri, text);
}

function at(line: number, character: number): Position {
    return { character, line };
}

/** Replaces the text from `start` to `end`. */
function edit(start: Position, end: Position, text: string) {
    return { range: { end, start }, text };
}

test.each([
    ['LF', '// 😀 a\u2028// b\n'],
    ['CRLF', '// 😀 a\u2028// b\r\n'],
    ['CR', '// 😀 a\u2028// b\r'],
])(
    'edits by range keep the server on the editor’s text: %s',
    async (_name, head) => {
        openPatch(`${head}kick: $saw(1)`);
        client.edit(uri, edit(at(1, 11), at(1, 12), '22'));
        expect(stateOf(uri).text).toBe(`${head}kick: $saw(22)`);
        // Each change is in the text the one before it left.
        client.edit(
            uri,
            edit(at(1, 11), at(1, 13), '3'),
            edit(at(0, 0), at(0, 0), '// 😀\n'),
            edit(at(2, 0), at(2, 4), 'snare'),
            edit(at(1, 3), at(1, 5), ''),
        );
        const text = `// 😀\n${head.replace('😀', '')}snare: $saw(3)`;
        expect(stateOf(uri)).toMatchObject({ text, version: 3 });
        expect(client.document(uri).text).toBe(text);
        expect(await hoverAt(uri, at(2, 8))).not.toBeNull();
        expect(await client.diagnostics(uri)).toEqual([]);
        client.change(uri, 'a: $saw(1)', 4);
        expect(stateOf(uri)).toMatchObject({ text: 'a: $saw(1)', version: 4 });
        client.close(uri);
    },
);

const FAILS = '/* fails to lower */';

vi.mock('@shoreline/lang', async (importOriginal) => {
    const lang = await importOriginal<typeof import('@shoreline/lang')>();
    const lowerShoreline: typeof lang.lowerShoreline = (parsed, ...rest) => {
        if (parsed.source.includes(FAILS)) {
            throw new RangeError('Maximum call stack size exceeded');
        }
        return lang.lowerShoreline(parsed, ...rest);
    };
    return { ...lang, lowerShoreline };
});

test.each([
    ['opened with', true],
    ['edited into', false],
])(
    'the server stays on the editor’s text when a patch is %s text it cannot read',
    async (_name, opened) => {
        const logged = vi.spyOn(console, 'error').mockReturnValue();
        const broken = `\n\n${FAILS}\nkick: $saw(1)\n`;
        openPatch(opened ? broken : 'kick: $saw(1)\n');
        if (!opened) {
            client.edit(uri, edit(at(0, 0), at(0, 0), `\n\n${FAILS}\n`));
        }
        expect(stateOf(uri).text).toBe(broken);
        const { version } = client.document(uri);
        expect(stateOf(uri).version).toBe(version);
        expect(await client.diagnostics(uri)).toMatchObject([
            {
                code: 'SL1000',
                range: { end: at(4, 0), start: at(0, 0) },
                severity: 1,
            },
        ]);
        expect(await hoverAt(uri, at(3, 7))).toBeNull();
        // What runs is the text, so it is refused rather than run as nothing.
        expect(
            await client.server.compileForRuntime({
                requestId: 'r',
                source: broken,
                type: 'compileForRuntime',
                uri,
            }),
        ).toMatchObject({ status: 'refused' });
        expect(logged).toHaveBeenCalled();
        logged.mockRestore();

        client.edit(uri, edit(at(2, 0), at(2, FAILS.length), 'b: $saw(2)'));
        const text = '\n\nb: $saw(2)\nkick: $saw(1)\n';
        expect(stateOf(uri).text).toBe(text);
        const symbols = await client.request<DocumentSymbol[]>(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
        );
        expect(
            symbols.map(({ name, range }) => [name, range.start.line]),
        ).toEqual([
            ['b', 2],
            ['kick', 3],
        ]);
        expect(await client.diagnostics(uri)).toEqual([]);
        expect(await hoverAt(uri, at(3, 7))).not.toBeNull();
        const kick = text.indexOf('kick');
        expect(
            store().mapOffsetSince(uri, version, broken.indexOf('kick')),
        ).toBe(kick);
        if (!opened) {
            expect(store().mapOffsetSince(uri, 1, 0)).toBe(kick);
        }
        client.close(uri);
    },
);

test('a patch with one statement nested too deeply keeps the others', async () => {
    openPatch(`kick: $saw(1)\nx: ${'['.repeat(20_000)}\n`);
    expect(await client.diagnostics(uri)).toMatchObject([
        {
            code: 'SL1000',
            message:
                'This statement could not be read. It may be nested too deeply.',
            range: { end: at(1, 1), start: at(1, 0) },
        },
    ]);
    expect(await hoverAt(uri, at(0, 7))).not.toBeNull();
    client.close(uri);
});

test('an offset moves with the text around it', () => {
    const text = 'kick: $saw(1)\nbass: $sine(2)';
    const saw = text.indexOf('$saw');
    const sine = text.indexOf('$sine');
    const moved = (offset: number, version = 1) =>
        store().mapOffsetSince(uri, version, offset);
    openPatch(text);
    expect(moved(saw)).toBe(saw);

    // An edit after the offset, then one before it.
    client.edit(uri, edit(at(0, 11), at(0, 12), '220'));
    expect([moved(saw), moved(sine)]).toEqual([saw, sine + 2]);
    client.edit(uri, edit(at(0, 0), at(0, 4), 'k'));
    expect([moved(saw), moved(sine)]).toEqual([saw - 3, sine - 1]);
    expect(moved(saw, 2)).toBe(saw - 3);
    expect(moved(saw - 3, 3)).toBe(saw - 3);

    // Text typed right at the offset pushes it along.
    client.edit(uri, edit(at(0, 3), at(0, 3), '/* */ '));
    expect(moved(saw)).toBe(saw + 3);

    // Text around the offset that is replaced loses it.
    client.edit(uri, edit(at(1, 6), at(1, 11), '$tri'));
    expect(moved(sine)).toBeNull();
    expect(stateOf(uri).text.slice(moved(saw)!)).toMatch(/^\$saw\(220\)/);

    // A whole new text keeps what it starts and ends with.
    client.change(uri, `${stateOf(uri).text}\nlead: $saw(3)`, 6);
    expect(moved(saw)).toBe(saw + 3);
    client.close(uri);
    expect(moved(saw)).toBeNull();
});

test('an offset in a version the server never had is lost', () => {
    openPatch('kick: $saw(1)');
    expect(store().mapOffsetSince(uri, 2, 6)).toBeNull();
    client.change(uri, 'kick: $saw(12)', 5);
    expect(store().mapOffsetSince(uri, 1, 6)).toBe(6);
    expect(store().mapOffsetSince(uri, 3, 6)).toBeNull();
    expect(store().canFollow(uri, 1)).toBe(true);
    expect(store().canFollow(uri, 3)).toBe(false);
    client.close(uri);
});

test('a version too many edits ago is lost', () => {
    openPatch('a');
    for (let version = 2; version <= 1002; version++) {
        client.change(uri, version % 2 ? 'a' : 'ab', version);
    }
    expect(store().canFollow(uri, 1)).toBe(false);
    expect(store().canFollow(uri, 2)).toBe(true);
    client.close(uri);
});

test.each([
    [
        'the call, for definition',
        38,
        44,
        SpanMapFeature.Definition,
        at(0, 5),
        at(0, 11),
    ],
    [
        'the bound name, for definition',
        4,
        7,
        SpanMapFeature.Definition,
        at(0, 11),
        at(0, 14),
    ],
    ['the bound name, for hover', 4, 7, SpanMapFeature.Hover, null, null],
    [
        'the name bound to, for hover',
        45,
        48,
        SpanMapFeature.Hover,
        at(0, 11),
        at(0, 14),
    ],
    [
        'the name bound to, for definition',
        45,
        48,
        SpanMapFeature.Definition,
        null,
        null,
    ],
])(
    'a range of the lowered code maps back for the features it is part of: %s',
    (_name, virtualStart, virtualEnd, feature, start, end) => {
        openPatch('bass: $saw(seq := 2)');
        const doc = stateOf(uri);
        expect(doc.lowered.code.split('\n')[0]).toBe(
            'let seq; const __sl_t0 = __sl_track(0, $saw((seq = __sl_bind(2))));',
        );
        const range = {
            end: at(0, virtualEnd),
            start: at(0, virtualStart),
        };
        expect(toPatchRange(doc, range, feature)).toEqual(
            start && { end, start },
        );
        client.close(uri);
    },
);
