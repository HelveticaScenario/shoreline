import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    cleanupStaleSessionMirrors,
    GuestAssetCache,
    HostAssetStore,
} from '../assetStore';
import { barAtHostMs, ClockSyncFilter, toLocalClockConfig } from '../clockSync';
import {
    encodeAssetChunkFrame,
    encodeJsonFrame,
    encodeYjsFrame,
    FrameDecoder,
    TAG_ASSET_CHUNK,
    TAG_JSON,
    TAG_YJS,
} from '../framing';
import {
    generateRoomCode,
    normalizeRoomCode,
    topicFromRoomCode,
} from '../roomCode';
import { WorkspaceDocStore } from '../workspaceDoc';

describe('framing', () => {
    it('decodes JSON, Yjs, and asset chunk frames across byte-by-byte chunk boundaries', () => {
        const f1 = encodeJsonFrame({ hello: 'world', n: 42 });
        const f2 = encodeYjsFrame('main.sl', new Uint8Array([1, 2, 3, 4, 5]));
        const f3 = encodeAssetChunkFrame('req-1', 1024, new Uint8Array([9, 8]));
        const combined = Buffer.concat([f1, f2, f3]);

        const decoder = new FrameDecoder();
        const frames = [];
        for (let i = 0; i < combined.length; i++) {
            frames.push(...decoder.push(combined.subarray(i, i + 1)));
        }

        expect(frames).toHaveLength(3);
        expect(frames[0]).toEqual({
            json: { hello: 'world', n: 42 },
            tag: TAG_JSON,
        });
        expect(frames[1]).toEqual({
            filePath: 'main.sl',
            tag: TAG_YJS,
            update: new Uint8Array([1, 2, 3, 4, 5]),
        });
        expect(frames[2]).toEqual({
            data: new Uint8Array([9, 8]),
            offset: 1024,
            reqId: 'req-1',
            tag: TAG_ASSET_CHUNK,
        });
    });

    it('rejects oversized paths, negative chunk offsets, and zero-length frames', () => {
        expect(() =>
            encodeYjsFrame('a'.repeat(70_000), new Uint8Array([1])),
        ).toThrow();
        expect(() =>
            encodeAssetChunkFrame('r1', -1, new Uint8Array([1])),
        ).toThrow();

        const decoder = new FrameDecoder();
        const badLen = Buffer.alloc(4);
        badLen.writeUInt32BE(0, 0);
        expect(() => decoder.push(badLen)).toThrow();
    });
});

describe('clockSync', () => {
    it('filters high-RTT outliers, rejects negative RTT, and resets on >2s wall-clock jumps', () => {
        const filter = new ClockSyncFilter();
        // True offset is +100ms (host ahead of guest by 100ms).
        filter.recordSample(1000, 1110, 1020, 20);
        filter.recordSample(2000, 2112, 2024, 24);
        // High-RTT spike should be excluded by lowest-RTT half filter.
        filter.recordSample(3000, 3500, 3600, 600);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Negative RTT is rejected without corrupting offset.
        filter.recordSample(4000, 9999, 3900, -5);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Abrupt >2s clock step resets stale window immediately.
        filter.recordSample(10_000, 15_010, 10_020, 20);
        expect(Math.round(filter.offsetMs)).toBe(5000);

        const cfg = toLocalClockConfig(
            {
                denominator: 4,
                numerator: 4,
                originBar: 0,
                originHostMs: 10_000,
                playing: true,
                tempo: 120,
            },
            filter.offsetMs,
        );
        expect(cfg.originMs).toBe(5000);
        // 120 BPM in 4/4 = 2 seconds per bar -> +4000ms = bar 2.
        expect(
            barAtHostMs(
                {
                    denominator: 4,
                    numerator: 4,
                    originBar: 0,
                    originHostMs: 10_000,
                    playing: true,
                    tempo: 120,
                },
                14_000,
            ),
        ).toBeCloseTo(2, 6);
    });
});

describe('roomCode', () => {
    it('generates high-entropy codes and derives deterministic normalized topics', () => {
        const code = generateRoomCode();
        expect(code).toMatch(/^[a-z]+-[a-z]+-[0-9a-f]{8}$/);
        expect(normalizeRoomCode(`  ${code.toUpperCase()}  `)).toBe(code);
        expect(
            topicFromRoomCode(code).equals(
                topicFromRoomCode(`  ${code.toUpperCase()} `),
            ),
        ).toBe(true);
    });
});

describe('WorkspaceDocStore', () => {
    it('normalizes CRLF, renames/deletes folder prefixes, and syncs from disk', () => {
        let netUpdates = 0;
        const store = new WorkspaceDocStore({
            onNetworkUpdate: () => {
                netUpdates++;
            },
            onRendererUpdate: () => {},
        });
        store.ensureDoc('sub/a.sl', 'line1\r\nline2\r\n');
        store.ensureDoc('sub/nested/b.sl', 'hello');
        store.ensureDoc('other.sl', 'keep');

        expect(store.getContent('sub/a.sl')).toBe('line1\nline2\n');

        netUpdates = 0;
        store.syncFromDisk('sub/a.sl', 'line1\nline2-updated\n');
        expect(netUpdates).toBe(1);
        expect(store.getContent('sub/a.sl')).toBe('line1\nline2-updated\n');
        store.syncFromDisk('sub/a.sl', 'line1\nline2-updated\n');
        expect(netUpdates).toBe(1);

        store.rename('sub', 'renamed');
        expect(store.has('sub/a.sl')).toBe(false);
        expect(store.getContent('renamed/a.sl')).toBe('line1\nline2-updated\n');
        expect(store.getContent('renamed/nested/b.sl')).toBe('hello');
        expect(store.getContent('other.sl')).toBe('keep');

        store.delete('renamed');
        expect(store.has('renamed/a.sl')).toBe(false);
        expect(store.has('renamed/nested/b.sl')).toBe(false);
        expect(store.getContent('other.sl')).toBe('keep');
    });
});

describe('HostAssetStore & GuestAssetCache', () => {
    const cleanups: string[] = [];

    afterEach(async () => {
        while (cleanups.length > 0) {
            await fsp.rm(cleanups.pop()!, { force: true, recursive: true });
        }
    });

    it('indexes assets, verifies SHA-256 blobs, rejects traversal, and cleans stale mirrors', async () => {
        const tmp = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-asset-'),
        );
        cleanups.push(tmp);
        const ws = path.join(tmp, 'ws');
        const cacheRoot = path.join(tmp, 'cache');
        await fsp.mkdir(path.join(ws, 'Wavs'), { recursive: true });
        await fsp.mkdir(path.join(cacheRoot, 'sessions', 'stale-old'), {
            recursive: true,
        });

        const payload = Buffer.from('sample-audio-data-1234');
        const expectedHash = createHash('sha256').update(payload).digest('hex');
        await fsp.writeFile(path.join(ws, 'Wavs', 'Kick.WAV'), payload);

        const hostStore = new HostAssetStore(ws);
        const manifest = await hostStore.rebuildManifest([
            {
                children: [
                    {
                        fileType: 'wav',
                        name: 'Kick.WAV',
                        path: 'Wavs/Kick.WAV',
                        type: 'file',
                    },
                ],
                name: 'Wavs',
                path: 'Wavs',
                type: 'directory',
            },
        ]);
        expect(manifest).toHaveLength(1);
        expect(manifest[0].sha256).toBe(expectedHash);

        const guestCache = new GuestAssetCache(cacheRoot, 'live-session');
        guestCache.updateManifest(manifest);

        // Stale session mirror was swept on construction.
        await expect(
            fsp.stat(path.join(cacheRoot, 'sessions', 'stale-old')),
        ).rejects.toThrow();

        // Case-insensitive lookup works for both audio and media paths.
        const entry = guestCache.getEntry('/wavs/kick.wav');
        expect(entry?.sha256).toBe(expectedHash);

        // Wrong SHA-256 payload is rejected.
        await expect(
            guestCache.writeBlob('0'.repeat(64), payload),
        ).rejects.toThrow(/hash mismatch/i);

        // Concurrent ensureAsset deduplicates fetches and mirrors safely.
        let fetchCount = 0;
        const fetcher = async () => {
            fetchCount++;
            return new Uint8Array(payload);
        };
        const [m1, m2] = await Promise.all([
            guestCache.ensureAsset(entry!, fetcher),
            guestCache.ensureAsset(entry!, fetcher),
        ]);
        expect(fetchCount).toBe(1);
        expect(m1).toBe(m2);
        expect(Buffer.compare(await fsp.readFile(m1), payload)).toBe(0);

        // Traversal paths are rejected.
        await expect(
            guestCache.ensureAsset(
                { ...entry!, path: '../escape.wav' },
                fetcher,
            ),
        ).rejects.toThrow(/Unsafe asset path/);

        // Stale cleanup preserves specified session and removes others.
        cleanupStaleSessionMirrors(cacheRoot, 'live-session');
        expect(
            (await fsp.stat(guestCache.sessionWorkspaceDir)).isDirectory(),
        ).toBe(true);
        await guestCache.cleanupSessionMirror();
        await expect(
            fsp.stat(guestCache.sessionWorkspaceDir),
        ).rejects.toThrow();
    });
});
