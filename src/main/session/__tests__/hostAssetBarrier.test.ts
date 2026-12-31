import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
} from '../../../shared/sessionTypes';
import {
    HostAssetBarrier,
    PEER_SILENT_MS,
    PEER_STALL_MS,
} from '../hostAssetBarrier';
import type { ConnectedGuest } from '../hostPeers';
import type { ControlMessage } from '../protocolSchemas';

function makeGuest(
    id: string,
    name: string,
): { guest: ConnectedGuest; sent: ControlMessage[] } {
    const sent: ControlMessage[] = [];
    const guest = {
        activeAssetStreams: new Map(),
        channels: {
            sendControl: (msg: ControlMessage) => {
                sent.push(msg);
                return true;
            },
        },
        heldAssets: new Set<string>(),
        // It goes on pinging, unless a test says otherwise.
        lastHeardMs: Number.POSITIVE_INFINITY,
        openFiles: new Set<string>(),
        peer: { color: '#5ec2f2', id, name, role: 'guest' as const },
    } as unknown as ConnectedGuest;
    return { guest, sent };
}

const ASSETS: AssetManifestEntry[] = [
    { kind: 'wav', path: 'wavs/kick.wav', sha256: 'a'.repeat(64), size: 1000 },
    { kind: 'wav', path: 'wavs/alan2.wav', sha256: 'b'.repeat(64), size: 4000 },
];

describe('HostAssetBarrier', () => {
    it('goes ahead without a guest whose own staged compile failed, but fails on an asset error', async () => {
        const barrier = new HostAssetBarrier(() => {});
        const a = makeGuest('peer-a', 'Alex');
        const b = makeGuest('peer-b', 'Sam');
        const guests = new Map<string, ConnectedGuest>([
            ['peer-a', a.guest],
            ['peer-b', b.guest],
        ]);
        const done = { assetCount: 0, bytesDone: 0, bytesTotal: 0, done: true };

        const compiled = barrier.prepare('song.sl', [], guests, 'kick: 1');
        let msg = a.sent.at(-1);
        if (msg?.type !== 'prepareAssets') {
            throw new Error('expected prepareAssets');
        }
        barrier.handlePeerProgress('peer-a', {
            ...done,
            error: 'Language server timed out',
            prepareFailed: true,
            syncId: msg.syncId,
        });
        barrier.handlePeerProgress('peer-b', { ...done, syncId: msg.syncId });
        expect(await compiled).toEqual({ ready: true });

        const fetched = barrier.prepare('song.sl', ASSETS, guests, 'kick: 1');
        msg = a.sent.at(-1);
        if (msg?.type !== 'prepareAssets') {
            throw new Error('expected prepareAssets');
        }
        barrier.handlePeerProgress('peer-a', {
            ...done,
            error: 'sha256 mismatch',
            syncId: msg.syncId,
        });
        barrier.handlePeerProgress('peer-b', { ...done, syncId: msg.syncId });
        expect(await fetched).toEqual({
            error: 'Asset sync failed for Alex: sha256 mismatch',
            ready: false,
        });
    });

    it('stays silent when all guests already have assets cached (no status bar flicker)', async () => {
        const states: Array<SessionAssetSyncState | null> = [];
        const barrier = new HostAssetBarrier((state) => {
            states.push(state);
        });
        const a = makeGuest('peer-a', 'Alex');
        const b = makeGuest('peer-b', 'Sam');
        const guests = new Map<string, ConnectedGuest>([
            ['peer-a', a.guest],
            ['peer-b', b.guest],
        ]);

        const wait = barrier.prepare('song.sl', ASSETS, guests, 'kick: 1');
        const msg = a.sent[0];
        expect(msg.type).toBe('prepareAssets');
        if (msg.type !== 'prepareAssets') {
            throw new Error('expected prepareAssets');
        }
        const syncId = msg.syncId;

        // Nothing broadcast yet while waiting to see whether any peer lacks the cache.
        expect(states).toHaveLength(0);
        expect(barrier.getState()).toBeNull();

        barrier.handlePeerProgress('peer-a', {
            assetCount: 0,
            bytesDone: 0,
            bytesTotal: 0,
            done: true,
            syncId,
        });
        expect(states).toHaveLength(0);

        barrier.handlePeerProgress('peer-b', {
            assetCount: 0,
            bytesDone: 0,
            bytesTotal: 0,
            done: true,
            syncId,
        });

        expect(await wait).toEqual({ ready: true });
        expect(states).toHaveLength(0);
        expect(barrier.getState()).toBeNull();
    });

    it('delays playback until all guests finish caching assets and reveals progress only for peers needing transfer', async () => {
        const states: Array<SessionAssetSyncState | null> = [];
        const barrier = new HostAssetBarrier((state) => {
            states.push(state);
        });
        const a = makeGuest('peer-a', 'Alex');
        const b = makeGuest('peer-b', 'Sam');
        const guests = new Map<string, ConnectedGuest>([
            ['peer-a', a.guest],
            ['peer-b', b.guest],
        ]);

        let resolved: { ready: boolean; error?: string } | undefined;
        const wait = barrier
            .prepare('song.sl', ASSETS, guests, 'kick: 1')
            .then((res) => {
                resolved = res;
                return res;
            });

        expect(a.sent).toHaveLength(1);
        expect(b.sent).toHaveLength(1);
        const msg = a.sent[0];
        expect(msg.type).toBe('prepareAssets');
        if (msg.type !== 'prepareAssets') {
            throw new Error('expected prepareAssets');
        }
        const syncId = msg.syncId;

        // Hidden until a peer reports it actually needs bytes.
        expect(states).toHaveLength(0);
        expect(resolved).toBeUndefined();

        // Peer A finishes immediately (already cached locally) -> still hidden.
        barrier.handlePeerProgress('peer-a', {
            assetCount: 0,
            bytesDone: 0,
            bytesTotal: 0,
            done: true,
            syncId,
        });
        await Promise.resolve();
        expect(resolved).toBeUndefined();
        expect(states).toHaveLength(0);

        // Peer B reports it needs 4000 bytes for 1 uncached asset -> banner reveals immediately at 0 / 4000.
        barrier.handlePeerProgress('peer-b', {
            assetCount: 1,
            bytesDone: 0,
            bytesTotal: 4000,
            done: false,
            syncId,
        });
        expect(states[0]).toMatchObject({
            assetCount: 1,
            bytesDone: 0,
            bytesTotal: 4000,
            syncId,
        });

        // Peer B reports partial progress then finishes.
        barrier.handlePeerProgress('peer-b', {
            assetCount: 1,
            bytesDone: 2500,
            bytesTotal: 4000,
            done: false,
            syncId,
        });
        expect(barrier.getState()?.bytesDone).toBe(2500);
        expect(barrier.getState()?.bytesTotal).toBe(4000);

        barrier.handlePeerProgress('peer-b', {
            assetCount: 1,
            bytesDone: 4000,
            bytesTotal: 4000,
            done: true,
            syncId,
        });

        expect(await wait).toEqual({ ready: true });
        expect(barrier.getState()).toBeNull();
        expect(states.at(-1)).toBeNull();
    });

    it('unblocks when a slow peer disconnects, sends cancelPrepareAssets on Stop, and surfaces peer sync errors', async () => {
        const states: Array<SessionAssetSyncState | null> = [];
        const barrier = new HostAssetBarrier((state) => states.push(state));
        const a = makeGuest('peer-a', 'Alex');
        const guests = new Map<string, ConnectedGuest>([['peer-a', a.guest]]);

        const wait1 = barrier.prepare('song.sl', ASSETS, guests, 'kick: 1');
        barrier.handlePeerDisconnected('peer-a');
        expect(await wait1).toEqual({ ready: true });
        expect(barrier.getState()).toBeNull();

        const b = makeGuest('peer-b', 'Sam');
        const guests2 = new Map<string, ConnectedGuest>([['peer-b', b.guest]]);
        const wait2 = barrier.prepare('song.sl', ASSETS, guests2, 'kick: 1');
        expect(barrier.cancel()).toBe(true);
        expect(await wait2).toEqual({ ready: false });
        expect(b.sent.some((m) => m.type === 'cancelPrepareAssets')).toBe(true);
        expect(barrier.getState()).toBeNull();

        const c = makeGuest('peer-c', 'Kai');
        const guests3 = new Map<string, ConnectedGuest>([['peer-c', c.guest]]);
        const wait3 = barrier.prepare('song.sl', ASSETS, guests3, 'kick: 1');
        const prepMsg = c.sent[0];
        if (prepMsg.type !== 'prepareAssets') {
            throw new Error('expected prepareAssets');
        }
        barrier.handlePeerProgress('peer-c', {
            assetCount: 1,
            bytesDone: 500,
            bytesTotal: 5000,
            done: true,
            error: 'Timed out downloading asset',
            syncId: prepMsg.syncId,
        });
        expect(await wait3).toEqual({
            error: 'Asset sync failed for Kai: Timed out downloading asset',
            ready: false,
        });
    });

    describe('stalled guests', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('starts soon without a guest that sends nothing at all, and does not wait for it again', async () => {
            vi.useFakeTimers();
            const barrier = new HostAssetBarrier(() => {});
            const { guest, sent } = makeGuest('peer-a', 'Alex');
            guest.lastHeardMs = Date.now();
            const guests = new Map([['peer-a', guest]]);
            const first = barrier.prepare('song.sl', [], guests, 'kick: 1');
            await vi.advanceTimersByTimeAsync(PEER_SILENT_MS + 1_000);
            expect(await first).toEqual({ ready: true });
            expect(sent.map(({ type }) => type)).toEqual([
                'prepareAssets',
                'cancelPrepareAssets',
            ]);
            expect(
                await barrier.prepare('song.sl', [], guests, 'kick: 2'),
            ).toEqual({ ready: true });
            expect(sent).toHaveLength(2);
        });

        it('waits for a guest whose word it was too busy to read', async () => {
            vi.useFakeTimers();
            const barrier = new HostAssetBarrier(() => {});
            const { guest, sent } = makeGuest('peer-a', 'Alex');
            guest.lastHeardMs = Date.now();
            void barrier.prepare(
                'song.sl',
                [],
                new Map([['peer-a', guest]]),
                'kick: 1',
            );
            await vi.advanceTimersByTimeAsync(1_500);
            vi.setSystemTime(Date.now() + PEER_SILENT_MS);
            await vi.advanceTimersByTimeAsync(2_000);
            expect(barrier.isActive()).toBe(true);
            await vi.advanceTimersByTimeAsync(PEER_SILENT_MS);
            expect(barrier.isActive()).toBe(false);
            expect(sent.at(-1)?.type).toBe('cancelPrepareAssets');
        });

        it('starts without a guest that stops reporting, and cancels its prepare', async () => {
            vi.useFakeTimers();
            const barrier = new HostAssetBarrier(() => {});
            const a = makeGuest('peer-a', 'Alex');
            const b = makeGuest('peer-b', 'Sam');
            const guests = new Map<string, ConnectedGuest>([
                ['peer-a', a.guest],
                ['peer-b', b.guest],
            ]);
            const wait = barrier.prepare('song.sl', ASSETS, guests, 'kick: 1');
            const prepMsg = a.sent[0];
            if (prepMsg.type !== 'prepareAssets') {
                throw new Error('expected prepareAssets');
            }

            // A guest that keeps reporting is never dropped, however long it takes.
            for (let t = 0; t < PEER_STALL_MS * 2; t += 10_000) {
                barrier.handlePeerProgress('peer-a', {
                    assetCount: 1,
                    bytesDone: t,
                    bytesTotal: PEER_STALL_MS * 2,
                    done: false,
                    syncId: prepMsg.syncId,
                });
                vi.advanceTimersByTime(10_000);
            }
            expect(barrier.isActive()).toBe(true);
            expect(b.sent.some((m) => m.type === 'cancelPrepareAssets')).toBe(
                true,
            );
            expect(a.sent.some((m) => m.type === 'cancelPrepareAssets')).toBe(
                false,
            );

            barrier.handlePeerProgress('peer-a', {
                assetCount: 1,
                bytesDone: 0,
                bytesTotal: 0,
                done: true,
                syncId: prepMsg.syncId,
            });
            expect(await wait).toEqual({ ready: true });
        });
    });
});
