import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { StreamBlobToWriter } from '../assetBlobWriter';
import {
    cleanupStaleSessionMirrors,
    findReferencedManifestEntries,
    indexManifest,
} from '../assetHelpers';
import {
    barAtHostMs,
    ClockSyncFilter,
    settleClockAtHostMs,
    toLocalClockConfig,
} from '../clockSync';
import { GuestAssetCache } from '../guestAssetCache';
import { HostAssetStore } from '../hostAssetStore';
import {
    attachSessionChannels,
    type AssetChunkMessage,
    type YjsWireMessage,
} from '../protocol';
import {
    RpcControlCommitSchema,
    SessionControlApplySchema,
} from '../protocolControlSchemas';
import { ControlMessageSchema, type ControlMessage } from '../protocolSchemas';
import { resolveInsideWorkspace } from '../hostWorkspaceFs';
import {
    generateRoomCode,
    normalizeRoomCode,
    topicFromRoomCode,
} from '../roomCode';
import { WorkspaceDocStore } from '../workspaceDoc';

/** Create a message-framed in-memory Duplex pair mimicking `@hyperswarm/secret-stream`. */
function createFramedPair(): [Duplex, Duplex] {
    let b!: Duplex;
    const a = new Duplex({
        objectMode: true,
        read() {},
        write(chunk, _enc, cb) {
            b.push(chunk);
            cb();
        },
    });
    b = new Duplex({
        objectMode: true,
        read() {},
        write(chunk, _enc, cb) {
            a.push(chunk);
            cb();
        },
    });
    return [a, b];
}

describe('protomux protocol & zod schemas', () => {
    it('multiplexes control, binary Yjs, and binary asset chunks over one stream', async () => {
        const [a, b] = createFramedPair();
        const recvControl: ControlMessage[] = [];
        const recvYjs: YjsWireMessage[] = [];
        const recvAssets: AssetChunkMessage[] = [];

        const chA = attachSessionChannels(a, {
            acceptsLargeControl: () => true,
            onControl: () => {},
            onYjs: () => {},
        });
        attachSessionChannels(b, {
            acceptsLargeControl: () => true,
            onAssetChunk: (m) => recvAssets.push(m),
            onControl: (m) => recvControl.push(m),
            onYjs: (m) => recvYjs.push(m),
        });

        chA.sendControl({
            guestKey: 'k',
            name: 'Alice',
            t0: 1234,
            type: 'hello',
        });
        chA.sendYjs({
            filePath: 'main.sl',
            payload: new Uint8Array([1, 2, 3, 4, 5]),
        });
        chA.sendYjs({
            filePath: 'main.sl',
            kind: 'control',
            payload: new Uint8Array([6]),
        });
        chA.sendYjs({
            filePath: 'main.sl',
            kind: 'undo',
            payload: new Uint8Array([7]),
        });
        chA.sendAssetChunk({
            data: new Uint8Array([9, 8]),
            offset: 1024,
            reqId: 'req-1',
        });

        await new Promise((r) => setTimeout(r, 20));

        expect(recvControl).toEqual([
            { guestKey: 'k', name: 'Alice', t0: 1234, type: 'hello' },
        ]);
        expect(recvYjs).toEqual([
            {
                filePath: 'main.sl',
                kind: 'typing',
                payload: new Uint8Array([1, 2, 3, 4, 5]),
            },
            {
                filePath: 'main.sl',
                kind: 'control',
                payload: new Uint8Array([6]),
            },
            {
                filePath: 'main.sl',
                kind: 'undo',
                payload: new Uint8Array([7]),
            },
        ]);
        expect(recvAssets).toEqual([
            { data: new Uint8Array([9, 8]), offset: 1024, reqId: 'req-1' },
        ]);
        a.destroy();
        b.destroy();
    });

    it('compresses and chunks large control messages (> 4 MiB welcome) without dropping the stream', async () => {
        const [a, b] = createFramedPair();
        const recvControl: ControlMessage[] = [];
        let closedErr: Error | undefined;
        let closed = false;

        const chA = attachSessionChannels(a, {
            acceptsLargeControl: () => true,
            onControl: () => {},
            onYjs: () => {},
        });
        attachSessionChannels(b, {
            acceptsLargeControl: () => true,
            onClose: (err) => {
                closed = true;
                closedErr = err;
            },
            onControl: (m) => recvControl.push(m),
            onYjs: () => {},
        });

        // Build a ~5.5 MiB welcome payload (e.g., large sample library workspace).
        const sha = 'a'.repeat(64);
        const manifest = Array.from({ length: 32_000 }, (_, i) => ({
            kind: 'wav' as const,
            path: `samples/kit_${String(i).padStart(5, '0')}/kick_long_name_${i}.wav`,
            sha256: sha,
            size: 12345,
        }));
        const fileTree = Array.from({ length: 8_000 }, (_, i) => ({
            fileType: 'wav' as const,
            name: `kick_${i}.wav`,
            path: `samples/kick_${i}.wav`,
            type: 'file' as const,
        }));
        const welcome: ControlMessage = {
            activeEditor: null,
            assignedPeerId: 'guest-1',
            claims: {},
            controlLocks: {},
            clock: {
                denominator: 4,
                numerator: 4,
                originBar: 0,
                originHostMs: 1000,
                playing: false,
                tempo: 120,
            },
            fileTree,
            hostName: 'Host',
            lastPlayback: null,
            manifest,
            manifestReady: true,
            openEditors: [],
            openEditorsRev: 0,
            peers: [
                { color: '#5ec2f2', id: 'host-1', name: 'Host', role: 'host' },
                {
                    color: '#f29d5e',
                    id: 'guest-1',
                    name: 'Guest',
                    role: 'guest',
                },
            ],
            t0: 100,
            t1: 105,
            type: 'welcome',
        };
        expect(
            Buffer.byteLength(JSON.stringify(welcome), 'utf8'),
        ).toBeGreaterThan(5 * 1024 * 1024);

        expect(chA.sendControl(welcome)).toBe(true);
        await new Promise((r) => setTimeout(r, 150));

        expect(closed).toBe(false);
        expect(closedErr).toBeUndefined();
        expect(recvControl).toHaveLength(1);
        expect(recvControl[0].type).toBe('welcome');
        if (recvControl[0].type === 'welcome') {
            expect(recvControl[0].manifest).toHaveLength(32_000);
            expect(recvControl[0].fileTree).toHaveLength(8_000);
        }

        const boom = new Error('ECONNRESET');
        b.destroy(boom);
        await new Promise((r) => setTimeout(r, 20));
        expect(closed).toBe(true);
        expect(closedErr?.message).toBe('ECONNRESET');
        a.destroy();
    });

    it('accepts stmt: slot IDs, spaces, and long facet IDs in claims and welcome schemas', () => {
        const longFacetId = `track:keys::${'a'.repeat(240)}`;
        const claims = {
            'main.sl': {
                'stmt:level': {
                    peerId: 'host-1',
                    slotId: 'stmt:level',
                },
                [longFacetId]: {
                    peerId: 'guest-1',
                    slotId: longFacetId,
                },
                'track:keys::my facet': {
                    peerId: 'guest-1',
                    slotId: 'track:keys::my facet',
                },
            },
        };
        expect(
            ControlMessageSchema.safeParse({ claims, type: 'claims' }).success,
        ).toBe(true);
        expect(
            ControlMessageSchema.safeParse({
                activeEditor: null,
                assignedPeerId: 'guest-1',
                claims,
                clock: {
                    denominator: 4,
                    numerator: 4,
                    originBar: 0,
                    originHostMs: 1000,
                    playing: false,
                    tempo: 120,
                },
                controlLocks: {},
                fileTree: [],
                hostName: 'Host',
                lastPlayback: null,
                manifest: [],
                manifestReady: true,
                openEditors: ['main.sl'],
                openEditorsRev: 1,
                peers: [],
                t0: 10,
                t1: 12,
                type: 'welcome',
            }).success,
        ).toBe(true);
    });

    it('leaves a large control message packed until its sender is accepted', async () => {
        const [a, b] = createFramedPair();
        const received: string[] = [];
        let accepted = false;
        const chA = attachSessionChannels(a, {
            acceptsLargeControl: () => true,
            onControl: () => {},
            onYjs: () => {},
        });
        attachSessionChannels(b, {
            acceptsLargeControl: () => accepted,
            onControl: (m) => received.push(m.type),
            onYjs: () => {},
        });
        const large: ControlMessage = {
            manifest: Array.from({ length: 2_000 }, (_, i) => ({
                kind: 'wav' as const,
                path: `samples/${i}.wav`,
                sha256: 'a'.repeat(64),
                size: 1,
            })),
            type: 'manifest',
        };
        chA.sendControl(large);
        await new Promise((r) => setTimeout(r, 50));
        expect(received).toEqual([]);
        accepted = true;
        chA.sendControl(large);
        await vi.waitFor(() => expect(received).toEqual(['manifest']));
        a.destroy();
        b.destroy();
    });

    it('rejects out-of-range clock tempo, invalid cursors, and unknown control message types', () => {
        expect(
            ControlMessageSchema.safeParse({
                command: {
                    clock: {
                        denominator: 4,
                        numerator: 4,
                        originBar: 0,
                        originHostMs: 1000,
                        playing: false,
                        tempo: 5000,
                    },
                    kind: 'stop',
                    senderId: 'h',
                    seq: 1,
                },
                type: 'playback',
            }).success,
        ).toBe(false);

        expect(
            ControlMessageSchema.safeParse({
                cursor: { column: 0, filePath: 'a.sl', lineNumber: 1 },
                peerId: 'p1',
                type: 'cursor',
            }).success,
        ).toBe(false);

        expect(
            ControlMessageSchema.safeParse({ type: 'unknown' }).success,
        ).toBe(false);

        // Strict RPC control commit schema validates kinds & rejects huge/malformed payloads.
        expect(
            RpcControlCommitSchema.safeParse({
                bufferPath: 'main.sl',
                group: [],
                kind: 'slider',
                label: 'Cut',
                value: 2.5,
            }).success,
        ).toBe(true);
        expect(
            RpcControlCommitSchema.safeParse({
                bufferPath: 'main.sl',
                group: [],
                kind: 'slider',
                label: 'Cut',
                value: Number.POSITIVE_INFINITY,
            }).success,
        ).toBe(false);
        expect(
            RpcControlCommitSchema.safeParse({
                bufferPath: 'main.sl',
                kind: 'unknown',
            }).success,
        ).toBe(false);

        // SessionControlApplySchema accepts modulated cable & polyphonic EQ / Keyframes params and rejects malformed ones.
        expect(
            SessionControlApplySchema.safeParse({
                bufferPath: 'main.sl',
                kind: 'inlinePanel',
                panelIndex: 0,
                panelKind: 'eq',
                params: {
                    sections: [
                        [
                            {
                                freq: {
                                    lane: 0,
                                    module: 'lfo_1',
                                    port: 'out',
                                    type: 'cable',
                                },
                                gain: [0, 3],
                                q: 1.5,
                                type: 'bell',
                            },
                        ],
                    ],
                },
            }).success,
        ).toBe(true);
        expect(
            SessionControlApplySchema.safeParse({
                bufferPath: 'main.sl',
                kind: 'inlinePanel',
                panelIndex: 0,
                panelKind: 'keyframes',
                params: {
                    keyframes: [
                        [
                            0,
                            0,
                            [
                                {
                                    module: 'lfo_1',
                                    port: 'out',
                                    type: 'cable',
                                },
                                4,
                            ],
                        ],
                        [[1, -1], 0.5, [[1, -2]]],
                    ],
                    wrap: true,
                },
            }).success,
        ).toBe(true);
        expect(
            SessionControlApplySchema.safeParse({
                bufferPath: 'main.sl',
                kind: 'inlinePanel',
                panelIndex: 0,
                panelKind: 'eq',
                params: { input: 1, sections: [] },
            }).success,
        ).toBe(false);
        expect(
            SessionControlApplySchema.safeParse({
                action: { type: 'gain', value: 999 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }).success,
        ).toBe(false);
    });

    it('resolves waitForDrain to false if the stream closes mid-transfer', async () => {
        const [a, b] = createFramedPair();
        const chA = attachSessionChannels(a, {
            acceptsLargeControl: () => true,
            onControl: () => {},
            onYjs: () => {},
        });
        attachSessionChannels(b, {
            acceptsLargeControl: () => true,
            onControl: () => {},
            onYjs: () => {},
        });
        a.destroy();
        b.destroy();
        expect(await chA.waitForDrain()).toBe(false);
    });
});

describe('findReferencedManifestEntries', () => {
    const entry = (p: string) => ({
        kind: 'wav' as const,
        path: p,
        sha256: 'a'.repeat(64),
        size: 1,
    });

    it('matches a bare file name by suffix only when one entry ends with it', () => {
        const index = indexManifest([
            entry('drums/kick.wav'),
            entry('old/kick.wav'),
            entry('pads/air.wav'),
        ]);
        const found = findReferencedManifestEntries(
            "a: $sampler('kick.wav')\nb: $sampler('air.wav')\nc: $cycle('kick snare')",
            index,
        );
        expect(found.map((e) => e.path)).toEqual(['pads/air.wav']);
    });

    it('finds nothing in a patch with no literals, ignoring paths in comments', () => {
        const index = indexManifest([entry('drums/kick.wav')]);
        expect(
            findReferencedManifestEntries(
                '// drums/kick.wav\na: $sine(440)',
                index,
            ),
        ).toEqual([]);
    });
});

describe('clockSync', () => {
    it('filters high-RTT outliers, rejects backward wall steps and drift, and ignores congestion stalls', () => {
        const filter = new ClockSyncFilter();
        // True offset is +100ms (host ahead of guest by 100ms).
        filter.recordSample(1000, 1110, 1020, 20);
        filter.recordSample(2000, 2112, 2024, 24);
        // High-RTT spike should be excluded by lowest-RTT half filter.
        filter.recordSample(3000, 3500, 3600, 600);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Backward wall-clock step is rejected even if monotonic RTT is positive.
        filter.recordSample(4000, 9999, 3900, 20);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Wall-vs-monotonic drift (>50ms) is rejected.
        filter.recordSample(5000, 5200, 5200, 20);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Congestion stall (>2s offset skew at high RTT >=500ms) does NOT wipe clean samples.
        filter.recordSample(6000, 10_000, 6800, 800);
        expect(Math.round(filter.offsetMs)).toBe(100);

        // Clean low-RTT >2s clock step resets stale window immediately.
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

    it('evaluates deferred tempo and time-signature transitions piecewise and settles cleanly', () => {
        // 120 BPM 4/4 (2000ms/bar) from bar 0 @ t=10_000ms until bar 2 (t=14_000ms),
        // then 240 BPM 3/4 (750ms/bar).
        const clock = {
            denominator: 4,
            nextDenominator: 4,
            nextNumerator: 3,
            nextOriginBar: 2,
            nextTempo: 240,
            numerator: 4,
            originBar: 0,
            originHostMs: 10_000,
            playing: true,
            tempo: 120,
        };

        // Before bar 2: still advances at 120 BPM 4/4.
        expect(barAtHostMs(clock, 12_000)).toBeCloseTo(1, 6);
        expect(barAtHostMs(clock, 13_500)).toBeCloseTo(1.75, 6);
        expect(settleClockAtHostMs(clock, 13_500)).toEqual(clock);

        // At and after bar 2 (t=14_000ms): advances at 240 BPM 3/4 (750ms/bar).
        expect(barAtHostMs(clock, 14_000)).toBeCloseTo(2, 6);
        expect(barAtHostMs(clock, 14_750)).toBeCloseTo(3, 6);

        // Settling after crossing promotes the new segment cleanly.
        const settled = settleClockAtHostMs(clock, 14_500);
        expect(settled).toEqual({
            denominator: 4,
            numerator: 3,
            originBar: 2,
            originHostMs: 14_000,
            playing: true,
            tempo: 240,
        });

        // toLocalClockConfig forwards next* fields with only originMs offset-adjusted.
        const cfg = toLocalClockConfig(clock, 500);
        expect(cfg).toEqual({
            denominator: 4,
            nextDenominator: 4,
            nextNumerator: 3,
            nextOriginBar: 2,
            nextTempo: 240,
            numerator: 4,
            originBar: 0,
            originMs: 9500,
            tempo: 120,
        });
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
    it('normalizes CRLF, renames in place preserving clientID, supports y-protocols/sync and RelativePosition', () => {
        let netUpdates = 0;
        const store = new WorkspaceDocStore({
            onNetworkUpdate: () => {
                netUpdates++;
            },
            onRendererUpdate: () => {},
        });
        const aDoc = store.ensureDoc('sub/a.sl', 'line1\r\nline2\r\n');
        const originalClientId = aDoc.doc.clientID;
        store.ensureDoc('sub/nested/b.sl', 'hello');
        store.ensureDoc('other.sl', 'keep');

        expect(store.getContent('sub/a.sl')).toBe('line1\nline2\n');

        netUpdates = 0;
        store.syncFromDisk('sub/a.sl', 'line1\nline2-updated\n', 'host');
        expect(netUpdates).toBe(1);
        expect(store.getContent('sub/a.sl')).toBe('line1\nline2-updated\n');
        store.syncFromDisk('sub/a.sl', 'line1\nline2-updated\n', 'host');
        expect(netUpdates).toBe(1);
        const deltas: unknown[] = [];
        aDoc.text.observe(({ delta }) => deltas.push(delta));
        store.syncFromDisk('sub/a.sl', 'line0\nline2-updated\n!', 'host');
        expect(deltas, 'as edits to only what differs').toEqual([
            [
                { delete: 5 },
                { insert: 'line0' },
                { retain: '\nline2-updated\n'.length },
                { insert: '!' },
            ],
        ]);
        store.syncFromDisk('sub/a.sl', 'line1\nline2-updated\n', 'host');

        // In-place rename preserves Y.Doc clientID and handles folder prefixes.
        store.rename('sub', 'renamed');
        expect(store.has('sub/a.sl')).toBe(false);
        expect(store.getContent('renamed/a.sl')).toBe('line1\nline2-updated\n');
        expect(store.ensureDoc('renamed/a.sl').doc.clientID).toBe(
            originalClientId,
        );
        expect(store.getContent('renamed/nested/b.sl')).toBe('hello');
        expect(store.getContent('other.sl')).toBe('keep');

        // RelativePosition resolves accurately on renamed doc.
        const rel = Array.from(
            Y.encodeRelativePosition(
                Y.createRelativePositionFromTypeIndex(aDoc.text, 6),
            ),
        );
        expect(store.resolveRelativePosition('renamed/a.sl', rel)).toBe(6);

        // y-protocols/sync SyncStep1 -> SyncStep2 reconciles a second store cleanly.
        const peerStore = new WorkspaceDocStore({
            onNetworkUpdate: () => {},
            onRendererUpdate: () => {},
        });
        peerStore.ensureDoc('renamed/a.sl');
        const step1 = peerStore.encodeSyncStep1('renamed/a.sl')!;
        const step2 = store.handleSyncMessage('renamed/a.sl', step1)?.reply;
        expect(step2).not.toBeNull();
        peerStore.handleSyncMessage('renamed/a.sl', step2!);
        expect(peerStore.getContent('renamed/a.sl')).toBe(
            'line1\nline2-updated\n',
        );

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

    it('indexes assets, streams verified SHA-256 blobs to disk, skips comments, and prunes stale mirrors', async () => {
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
        expect(hostStore.isReady()).toBe(true);
        expect(await hostStore.waitReady()).toEqual(manifest);
        expect(manifest).toHaveLength(1);
        expect(manifest[0].sha256).toBe(expectedHash);

        const guestCache = new GuestAssetCache(cacheRoot, 'live-session');
        guestCache.updateManifest(manifest);

        // Stale session mirror swept asynchronously on construction.
        await cleanupStaleSessionMirrors(cacheRoot, 'live-session');
        await expect(
            fsp.stat(path.join(cacheRoot, 'sessions', 'stale-old')),
        ).rejects.toThrow();

        // Case-insensitive lookup works for both audio and media paths.
        const entry = guestCache.getEntry('/wavs/kick.wav');
        expect(entry?.sha256).toBe(expectedHash);

        // Wrong SHA-256 payload is rejected.
        await expect(
            guestCache.ensureAsset(
                { ...entry!, sha256: '0'.repeat(64) },
                async (writer) => {
                    await writer.writeChunk(0, new Uint8Array(payload));
                },
            ),
        ).rejects.toThrow(/hash mismatch/i);

        let fetchCount = 0;
        const streamBlob: StreamBlobToWriter = async (writer) => {
            fetchCount++;
            await writer.writeChunk(0, new Uint8Array(payload));
        };
        // A comment mentioning an asset path does not reference it.
        expect(
            guestCache.findReferencedEntries(
                "// unused: Wavs/Kick.WAV\nout: $sine('c4')",
            ),
        ).toEqual([]);

        // Concurrent ensureAsset deduplicates streaming fetches and mirrors safely.
        const [m1, m2] = await Promise.all([
            guestCache.ensureAsset(entry!, streamBlob),
            guestCache.ensureAsset(entry!, streamBlob),
        ]);
        expect(fetchCount).toBe(1);
        expect(m1).toBe(m2);
        expect(Buffer.compare(await fsp.readFile(m1), payload)).toBe(0);

        // Updating manifest with a new SHA-256 unlinks the stale mirror so re-fetch writes fresh bytes.
        const payloadV2 = Buffer.from('sample-audio-data-v2-updated');
        const hashV2 = createHash('sha256').update(payloadV2).digest('hex');
        const entryV2 = {
            ...entry!,
            sha256: hashV2,
            size: payloadV2.byteLength,
        };
        guestCache.updateManifest([entryV2]);
        await new Promise((r) => setTimeout(r, 20));
        await expect(fsp.stat(m1)).rejects.toThrow();

        const mV2 = await guestCache.ensureAsset(entryV2, async (writer) => {
            await writer.writeChunk(0, new Uint8Array(payloadV2));
        });
        expect(Buffer.compare(await fsp.readFile(mV2), payloadV2)).toBe(0);

        // Updating manifest without Kick.WAV unlinks the mirror file.
        guestCache.updateManifest([]);
        await new Promise((r) => setTimeout(r, 20));
        await expect(fsp.stat(mV2)).rejects.toThrow();

        // Dangling symlink pointing outside the workspace is rejected by resolveInsideWorkspace.
        const outsideTarget = path.join(tmp, 'outside-secret.txt');
        const linkPath = path.join(ws, 'dangling-link.sl');
        await fsp.symlink(outsideTarget, linkPath);
        expect(() => resolveInsideWorkspace(ws, 'dangling-link.sl')).toThrow(
            /escapes workspace/i,
        );

        // Traversal paths are rejected.
        await expect(
            guestCache.ensureAsset(
                { ...entry!, path: '../escape.wav' },
                streamBlob,
            ),
        ).rejects.toThrow(/Unsafe session path/);

        expect(
            (await fsp.stat(guestCache.sessionWorkspaceDir)).isDirectory(),
        ).toBe(true);
        await guestCache.cleanupSessionMirror();
        await expect(
            fsp.stat(guestCache.sessionWorkspaceDir),
        ).rejects.toThrow();
    });

    it('extracts and fetches assets across top-level declarations and tracks', async () => {
        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-asset-'));
        cleanups.push(tmp);
        const ws = path.join(tmp, 'host-ws');
        const cache = path.join(tmp, 'guest-cache');
        await fsp.mkdir(path.join(ws, 'wavs'), { recursive: true });
        const wavBytes = Buffer.from('kick-wav-bytes');
        await fsp.writeFile(path.join(ws, 'wavs/kick.wav'), wavBytes);

        const hostStore = new HostAssetStore(ws);
        const manifest = await hostStore.rebuildManifest([
            {
                children: [
                    {
                        fileType: 'wav',
                        name: 'kick.wav',
                        path: 'wavs/kick.wav',
                        type: 'file',
                    },
                ],
                name: 'wavs',
                path: 'wavs',
                type: 'directory',
            },
        ]);
        const guestCache = new GuestAssetCache(cache, 'sess-assets');
        guestCache.updateManifest(manifest);

        let fetches = 0;
        const streamBlob: StreamBlobToWriter = async (writer) => {
            fetches++;
            for await (const chunk of hostStore.readChunks(
                writer.expectedSha256,
            )) {
                await writer.writeChunk(chunk.offset, chunk.data);
            }
        };

        const patchSource = [
            "lead: $saw('c2')",
            "const s = $sampler('wavs/kick.wav')",
            'kick: s.track({ gain: 4 })',
        ].join('\n');
        await guestCache.ensureAssetsWithProgress(
            guestCache.findReferencedEntries(patchSource),
            streamBlob,
        );
        expect(fetches).toBe(1);
        const mirrored = path.join(
            guestCache.sessionWorkspaceDir,
            'wavs/kick.wav',
        );
        expect(Buffer.compare(await fsp.readFile(mirrored), wavBytes)).toBe(0);
    });
});
