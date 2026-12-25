/**
 * A sample a guest downloads belongs to the sample, not to the Update that
 * first asked for it: a newer Update that needs it carries on the same
 * download, and one pressed after a cancel gets its own.
 */
import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetManifestEntry } from '../../../shared/sessionTypes';
import type { AssetBlobWriter } from '../assetBlobWriter';
import { GuestAssetCache } from '../guestAssetCache';
import { GuestAssetSync } from '../guestAssetSync';
import type { ControlMessage } from '../protocolSchemas';
import { makeBridge } from './sessionPeerDocs';

const wavEntry = (name: string, content: Buffer): AssetManifestEntry => ({
    kind: 'wav',
    path: `wavs/${name}`,
    sha256: createHash('sha256').update(content).digest('hex'),
    size: content.byteLength,
});
const KICK_BYTES = Buffer.from('kick-sample-bytes');
const KICK = wavEntry('kick.wav', KICK_BYTES);
const SNARE_BYTES = Buffer.from('snare-bytes');
const SNARE = wavEntry('snare.wav', SNARE_BYTES);

/** One download the host is asked for, held until the test sends its bytes. */
interface Stream {
    signal: AbortSignal;
    /** Sends the whole sample, the kick unless told otherwise. */
    send: (content?: Buffer) => Promise<void>;
}

let tmp: string;
const unhandled: unknown[] = [];
const noteUnhandled = (err: unknown) => unhandled.push(err);

beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-guest-sync-'));
    unhandled.length = 0;
    process.on('unhandledRejection', noteUnhandled);
});

afterEach(async () => {
    process.off('unhandledRejection', noteUnhandled);
    await fsp.rm(tmp, { force: true, recursive: true });
});

function guest() {
    const streams: Stream[] = [];
    const sent: Array<ControlMessage & { type: 'assetSyncProgress' }> = [];
    const prepared: string[] = [];
    const assetCache = new GuestAssetCache(tmp, 'live');
    assetCache.updateManifest([KICK]);
    const sync = new GuestAssetSync({
        assetCache,
        bridge: makeBridge({
            prepareSessionPatch: async (_path, source) => {
                prepared.push(source);
            },
        }),
        emitState: () => {},
        getPeerId: () => 'guest',
        isDisposed: () => false,
        sendControl: (msg) => {
            if (msg.type === 'assetSyncProgress') {
                sent.push(msg);
            }
        },
        streamBlob: (writer: AssetBlobWriter, signal) =>
            new Promise<void>((resolve, reject) => {
                signal.addEventListener('abort', () =>
                    reject(new Error('stream aborted')),
                );
                streams.push({
                    send: async (content = KICK_BYTES) => {
                        await writer.writeChunk(0, new Uint8Array(content));
                        resolve();
                    },
                    signal,
                });
            }),
    });
    const prepare = (syncId: string) =>
        sync.onPrepareAssets({
            assets: [KICK],
            bufferPath: 'song.sl',
            source: `// ${syncId}`,
            syncId,
        });
    const finalReport = (syncId: string) =>
        vi.waitFor(() => {
            const report = sent.find((m) => m.syncId === syncId && m.done);
            expect(report).toBeDefined();
            return report!;
        });
    return { finalReport, prepare, prepared, sent, streams, sync };
}

describe('a guest downloading a sample for an Update', () => {
    it('tells the host it is preparing even when it has every sample', async () => {
        const { finalReport, prepare, sent, streams } = guest();
        prepare('first');
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        await streams[0].send();
        await finalReport('first');

        prepare('cached');
        expect(sent.at(-1)).toMatchObject({
            bytesTotal: 0,
            done: false,
            syncId: 'cached',
        });
        await finalReport('cached');
    });

    it('carries the download on for a second Update pressed meanwhile', async () => {
        const { finalReport, prepare, prepared, sent, streams } = guest();
        prepare('first');
        await vi.waitFor(() => expect(streams).toHaveLength(1));

        prepare('second');
        await streams[0].send();

        const report = await finalReport('second');
        expect(report.error).toBeUndefined();
        expect(report.bytesDone).toBe(KICK.size);
        expect(streams).toHaveLength(1);
        expect(prepared).toEqual(['// second']);
        expect(sent.some((m) => m.syncId === 'first' && m.done)).toBe(false);
        expect(unhandled).toEqual([]);
    });

    it('starts the download again for an Update pressed at once after a cancel', async () => {
        const { finalReport, prepare, prepared, streams, sync } = guest();
        prepare('first');
        await vi.waitFor(() => expect(streams).toHaveLength(1));

        sync.onCancelPrepareAssets('first');
        prepare('second');
        await vi.waitFor(() => expect(streams).toHaveLength(2));
        expect(streams[0].signal.aborted).toBe(true);
        await streams[1].send();

        const report = await finalReport('second');
        expect(report.error).toBeUndefined();
        expect(prepared).toEqual(['// second']);
        expect(unhandled).toEqual([]);
    });
});

describe('a guest downloading for itself', () => {
    it('has one row beside everyone else, until the last of its downloads ends', async () => {
        const { streams, sync } = guest();
        const listed = (shared: string[]) =>
            sync
                .withOwnDownload({
                    peers: shared.map((peerId) => ({
                        bytesDone: 0,
                        bytesTotal: 0,
                        done: false,
                        peerId,
                        reported: true,
                    })),
                })
                ?.peers.map(({ peerId }) => peerId);
        const kick = sync.ensureEntriesWithLocalBanner([KICK]);
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        const snare = sync.ensureEntriesWithLocalBanner([SNARE]);
        await vi.waitFor(() => expect(streams).toHaveLength(2));
        expect(listed(['alex'])).toEqual(['alex', 'guest']);
        expect(listed(['alex', 'guest'])).toEqual(['alex', 'guest']);

        await streams[0].send();
        await kick;
        expect(sync.withOwnDownload(null)?.peers).toMatchObject([
            { bytesTotal: SNARE.size, peerId: 'guest' },
        ]);
        await streams[1].send(SNARE_BYTES);
        await snare;
        expect(listed(['alex'])).toEqual(['alex']);
        expect(sync.withOwnDownload(null)).toBeNull();
    });

    it.each([
        ['pressing Cancel', (sync: GuestAssetSync) => sync.cancelLocal()],
        ['leaving', (sync: GuestAssetSync) => sync.dispose()],
    ])('has every download under way stopped by %s', async (_how, stop) => {
        const { streams, sync } = guest();
        const downloads = [KICK, KICK].map((entry) =>
            expect(sync.ensureEntriesWithLocalBanner([entry])).rejects.toThrow(
                'Asset sync cancelled',
            ),
        );
        await vi.waitFor(() => expect(streams).toHaveLength(1));

        stop(sync);
        await Promise.all(downloads);
        expect(streams[0].signal.aborted).toBe(true);
        expect(sync.withOwnDownload(null)).toBeNull();
    });
});
