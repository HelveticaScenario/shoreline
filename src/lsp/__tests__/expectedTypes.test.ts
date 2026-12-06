import { afterEach, expect, test, vi } from 'vitest';
import { client, startClient } from './sharedClient';

startClient();

afterEach(() => {
    vi.restoreAllMocks();
});

let opened = 0;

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
    expect(open.lowerings).toBe(plain.open.lowerings + 1);
});

test('a := value that is a call costs nothing more', async () => {
    const plain = await workOf('// a\nb: $saw(1)', '// b\nb: $saw(1)');
    const called = (more: string) =>
        `// ${more}\nb: $saw(seq := $\`c e\`).amp($perc(seq.fast(2)))`;
    expect(await workOf(called('a'), called('b'))).toEqual(plain);
});
