/**
 * How a sample goes down a link that also carries what people play.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { HostAssetStore } from '../hostAssetStore';
import type { AssetChunkMessage, SessionChannels } from '../protocol';

const SAMPLE = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));

/** What a guest takes in over a socket that `flush` settles. */
function guest(flush: () => Promise<boolean>, onChunk = () => {}) {
    const chunks: AssetChunkMessage[] = [];
    const sendControl = vi.fn(() => true);
    const channels = {
        sendAssetChunk: (chunk: AssetChunkMessage) => {
            onChunk();
            return chunks.push(chunk) > 0;
        },
        sendControl,
        socket: { destroyed: false, flush },
    } as unknown as SessionChannels;
    return { channels, chunks, sendControl };
}

/** Streams a sample that is on disk. */
async function stream(channels: SessionChannels) {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-assets-'));
    onTestFinished(() => fsp.rm(tmp, { force: true, recursive: true }));
    await fsp.writeFile(path.join(tmp, 'pad.wav'), SAMPLE);
    const store = new HostAssetStore(tmp);
    const [{ sha256 }] = await store.rebuildManifest([
        { fileType: 'wav', name: 'pad.wav', path: 'pad.wav', type: 'file' },
    ]);
    await store.streamToGuest(channels, new Map(), 'r1', sha256, () => false);
}

describe('streaming a sample to a guest', () => {
    it('sends it whole', async () => {
        const { channels, chunks, sendControl } = guest(async () => true);
        await stream(channels);
        const received = Buffer.concat(chunks.map(({ data }) => data));
        expect(received.equals(SAMPLE)).toBe(true);
        expect(sendControl.mock.calls).toEqual([
            [{ ok: true, reqId: 'r1', type: 'assetEnd' }],
        ]);
    });

    it('stops when the link closes', async () => {
        const { channels, chunks, sendControl } = guest(async () => false);
        await stream(channels);
        expect(chunks).toHaveLength(1);
        expect(sendControl).not.toHaveBeenCalled();
    });

    it.each([
        ['a slow link', 50, 20],
        ['a fast link', 2, 20],
        ['a long link', 10, 150],
    ])(
        'keeps %s busy but leaves room for notes',
        async (_what, msPerChunk, roundTrip) => {
            vi.useFakeTimers();
            onTestFinished(() => void vi.useRealTimers());
            const CHUNKS = 400;
            // When the link has passed on everything written to it.
            let clearAt = 0;
            const waits: number[] = [];
            const { channels, chunks } = guest(
                () => {
                    const arrivesIn = clearAt - performance.now() + roundTrip;
                    return new Promise((resolve) =>
                        setTimeout(() => resolve(true), arrivesIn),
                    );
                },
                () => {
                    const now = performance.now();
                    clearAt = Math.max(now, clearAt) + msPerChunk;
                    waits.push(clearAt - now);
                },
            );
            const store = new HostAssetStore('');
            vi.spyOn(store, 'readChunks').mockImplementation(
                async function* () {
                    for (let offset = 0; offset < CHUNKS; offset++) {
                        yield { data: new Uint8Array(1), offset };
                    }
                },
            );
            const startedAt = performance.now();
            const done = store.streamToGuest(
                channels,
                new Map(),
                'r1',
                'hash',
                () => false,
            );
            await vi.runAllTimersAsync();
            await done;
            expect(chunks).toHaveLength(CHUNKS);
            const took = performance.now() - startedAt;
            expect((CHUNKS * msPerChunk) / took).toBeGreaterThan(0.6);
            // How long a note sent then would wait, in chunks.
            expect(Math.max(...waits) / msPerChunk).toBeLessThan(3);
        },
    );
});
