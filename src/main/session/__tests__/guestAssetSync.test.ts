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

const SAMPLE = Buffer.from('kick-sample-bytes');
const KICK: AssetManifestEntry = {
    kind: 'wav',
    path: 'wavs/kick.wav',
    sha256: createHash('sha256').update(SAMPLE).digest('hex'),
    size: SAMPLE.byteLength,
};

/** One download the host is asked for, held until the test sends its bytes. */
interface Stream {
    signal: AbortSignal;
    send: () => Promise<void>;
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
        getSelf: () => ({ name: 'Guest', peerId: 'guest' }),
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
                    send: async () => {
                        await writer.writeChunk(0, new Uint8Array(SAMPLE));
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
            assetCount: 0,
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
