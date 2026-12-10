import { afterEach, expect, test, vi } from 'vitest';
import { LSPErrorCodes } from 'vscode-languageserver-protocol';
import { client, startClient } from './sharedClient';
import { freezeTsc, killTsc, posixTest } from './tscFixtures';

startClient();

afterEach(() => {
    vi.restoreAllMocks();
});

let opened = 0;

/** Well under the time the server gives a read of expected types. */
const EXPECTED_TYPES_WAIT_MS = 3000;

/** What the server asks of tsc to open `patch`, then to take in `edited`. */
async function workOf(
    patch: string,
    edited: string,
): Promise<{ open: Work; edit: Work }> {
    const { bridge } = client.server;
    const syncs = vi.spyOn(bridge, 'syncOverlay');
    const sessions = vi.spyOn(bridge, 'getSyncedApi');
    const uri = `file:///expected-${opened++}.sl`;
    const pull = () =>
        client.request('textDocument/diagnostic', { textDocument: { uri } });
    const counted = (): Work => {
        const work = {
            lowerings: syncs.mock.calls.filter(([to]) => to.endsWith('.ts'))
                .length,
            sessions: sessions.mock.calls.length,
        };
        syncs.mockClear();
        sessions.mockClear();
        return work;
    };
    client.open(uri, patch);
    await pull();
    const open = counted();
    client.edit(uri, { text: edited });
    await pull();
    const edit = counted();
    client.close(uri);
    return { edit, open };
}

interface Work {
    lowerings: number;
    sessions: number;
}

const objectValue = (more: string) =>
    `// ${more}\na: $keyframes([0, 5], k := { playhead: 1 }).amp($keyframes([0, 1], k))`;

test('an edit that keeps what a := value expects lowers the patch once', async () => {
    const plain = await workOf('// a\nb: $saw(1)', '// b\nb: $saw(1)');
    const { edit, open } = await workOf(objectValue('a'), objectValue('b'));
    expect(edit).toEqual({
        lowerings: plain.edit.lowerings,
        sessions: plain.edit.sessions + 1,
    });
    // Opened, the patch has no expected types to start from.
    expect(open).toEqual({
        lowerings: plain.open.lowerings + 1,
        sessions: plain.open.sessions + 1,
    });
});

test('values given to one call are read once more, as it infers from each', async () => {
    const plain = await workOf('// a\nb: $saw(1)', '// b\nb: $saw(1)');
    const shared = (more: string) =>
        `// ${more}\na: $keyframes(r := [0, 5], k := { playhead: 1 })`;
    const { edit, open } = await workOf(shared('a'), shared('b'));
    expect(open).toEqual({
        lowerings: plain.open.lowerings + 1,
        sessions: plain.open.sessions + 2,
    });
    expect(edit).toEqual({
        lowerings: plain.edit.lowerings,
        sessions: plain.edit.sessions + 1,
    });
});

test('a type that may name one the patch declares is checked once more', async () => {
    const plain = await workOf('// a\nb: $saw(1)', '// b\nb: $saw(1)');
    const named = (more: string) =>
        `// ${more}\ntype K = { a: number }\nconst g = (k: K) => 1\nb: $saw(g(x := { a: 1 }))`;
    const { edit, open } = await workOf(named('a'), named('b'));
    expect(open).toEqual({
        lowerings: plain.open.lowerings + 1,
        sessions: plain.open.sessions + 2,
    });
    expect(edit).toEqual({
        lowerings: plain.edit.lowerings,
        sessions: plain.edit.sessions + 1,
    });
});

test('a := value that is a call costs nothing more', async () => {
    const plain = await workOf('// a\nb: $saw(1)', '// b\nb: $saw(1)');
    const called = (more: string) =>
        `// ${more}\nb: $saw(seq := $\`c e\`).amp($perc(seq.fast(2)))`;
    expect(await workOf(called('a'), called('b'))).toEqual(plain);
});

posixTest(
    'while expected types settle, text is formatted and a request can be cancelled',
    async () => {
        const { bridge } = client.server;
        const uri = `file:///expected-${opened++}.sl`;
        await vi.waitFor(() => expect(bridge.isReady).toBe(true), {
            timeout: 30_000,
        });
        await freezeTsc(bridge);
        try {
            client.open(uri, 'a: $keyframes([0, 5],   k := { playhed: 1 })');
            const start = performance.now();
            expect(
                await client.request('textDocument/formatting', {
                    options: { insertSpaces: true, tabSize: 4 },
                    textDocument: { uri },
                }),
            ).toHaveLength(1);
            const { id, result } = client.start('textDocument/hover', {
                position: { character: 3, line: 0 },
                textDocument: { uri },
            });
            client.cancel(id);
            await expect(result).rejects.toMatchObject({
                code: LSPErrorCodes.RequestCancelled,
            });
            // Far sooner than reading expected types may take.
            expect(performance.now() - start).toBeLessThan(
                EXPECTED_TYPES_WAIT_MS,
            );
        } finally {
            killTsc(bridge);
        }
        // Once tsc is back, the patch is checked as its := value expects.
        await vi.waitFor(
            async () =>
                expect(
                    (await client.diagnostics(uri)).map(({ code }) => code),
                ).toContain(2561),
            { interval: 200, timeout: 30_000 },
        );
        client.close(uri);
    },
    60_000,
);
