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
import { PatchRuns } from '../../dsl/patchRuns';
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

    it('shows a download of its own as one it cannot cancel', async () => {
        const { streams, sync } = guest();
        const fetched = sync.ensureEntriesWithLocalBanner([KICK]);
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        expect(sync.getOwnDownload()).toMatchObject({
            assetCount: 1,
            isOwnDownload: true,
        });
        await streams[0].send();
        await fetched;
        expect(sync.getOwnDownload()).toBeNull();
    });

    it('carries a download of its own on for a newer patch that needs it', async () => {
        const { streams, sync } = guest();
        const runs = new PatchRuns(() => null);
        const run = () =>
            runs.run(
                false,
                (ended) => sync.ensureEntriesWithLocalBanner([KICK], ended),
                () => 'ran',
            );
        const first = run();
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        const second = run();
        expect(await first).toBeNull();
        expect(sync.getOwnDownload()).toMatchObject({ assetCount: 1 });
        await streams[0].send();
        expect(await second).toBe('ran');
        expect(streams).toHaveLength(1);
        expect(sync.getOwnDownload()).toBeNull();
        expect(unhandled).toEqual([]);
    });

    it('stops a download of its own once what needs it has ended', async () => {
        const { streams, sync } = guest();
        const ended = new AbortController();
        const fetched = sync.ensureEntriesWithLocalBanner([KICK], ended.signal);
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        ended.abort();
        await expect(fetched).rejects.toThrow('cancelled');
        expect(streams[0].signal.aborted).toBe(true);
        expect(sync.getOwnDownload()).toBeNull();
        expect(unhandled).toEqual([]);
    });
});
