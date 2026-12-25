import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
} from '../../../shared/sessionTypes';
import {
    HostAssetBarrier,
    PEER_STALL_MS,
    type AssetProgressUpdate,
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
        openFiles: new Set<string>(),
        peer: { color: '#5ec2f2', id, name, role: 'guest' as const },
    } as unknown as ConnectedGuest;
    return { guest, sent };
}

/** Starts a prepare for everyone in `names`, whose ids are their names. */
function prepareFor(barrier: HostAssetBarrier, names: readonly string[]) {
    const made = names.map((name) => makeGuest(name, name));
    const guests = new Map(names.map((name, i) => [name, made[i].guest]));
    const result = barrier.prepare('song.sl', ASSETS, guests, 'kick: 1');
    const [msg] = made[0].sent;
    if (msg.type !== 'prepareAssets') {
        throw new Error('expected prepareAssets');
    }
    return { guests, result, syncId: msg.syncId };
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
        const done = { bytesDone: 0, bytesTotal: 0, done: true };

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
            bytesDone: 0,
            bytesTotal: 0,
            done: true,
            syncId,
        });
        expect(states).toHaveLength(0);

        barrier.handlePeerProgress('peer-b', {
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
            bytesDone: 0,
            bytesTotal: 4000,
            done: false,
            syncId,
        });
        expect(states[0]).toEqual({
            peers: [
                {
                    bytesDone: 0,
                    bytesTotal: 0,
                    done: true,
                    peerId: 'peer-a',
                    reported: true,
                },
                {
                    bytesDone: 0,
                    bytesTotal: 4000,
                    done: false,
                    peerId: 'peer-b',
                    reported: true,
                },
            ],
        });

        // Peer B reports partial progress then finishes.
        barrier.handlePeerProgress('peer-b', {
            bytesDone: 2500,
            bytesTotal: 4000,
            done: false,
            syncId,
        });
        expect(barrier.getState()?.peers[1]).toMatchObject({
            bytesDone: 2500,
            bytesTotal: 4000,
        });

        barrier.handlePeerProgress('peer-b', {
            bytesDone: 4000,
            bytesTotal: 4000,
            done: true,
            syncId,
        });

        expect(await wait).toEqual({ ready: true });
        expect(barrier.getState()).toBeNull();
        expect(states.at(-1)).toBeNull();
    });

    it('tells a peer it has not heard from apart from one preparing with nothing to download', () => {
        const barrier = new HostAssetBarrier(() => {});
        const { syncId } = prepareFor(barrier, ['Alex', 'Sam', 'Kai']);
        const started = { bytesDone: 0, done: false, syncId };
        barrier.handlePeerProgress('Sam', {
            ...started,
            bytesTotal: 0,
        });
        expect(barrier.getState()).toBeNull();
        barrier.handlePeerProgress('Kai', {
            ...started,
            bytesTotal: 4000,
        });

        expect(
            barrier.getState()?.peers.map((p) => [p.peerId, p.reported]),
        ).toEqual([
            ['Alex', false],
            ['Sam', true],
            ['Kai', true],
        ]);
        barrier.cancel();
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

    it('names whoever could not download as they are called by then', async () => {
        const barrier = new HostAssetBarrier(() => {});
        const { guests, result, syncId } = prepareFor(barrier, ['Alex']);
        const alex = guests.get('Alex')!;
        alex.peer = { ...alex.peer, name: 'Alexa' };
        barrier.handlePeerProgress('Alex', {
            bytesDone: 500,
            bytesTotal: 5000,
            done: true,
            error: 'Timed out',
            syncId,
        });
        expect(await result).toEqual({
            error: 'Asset sync failed for Alexa: Timed out',
            ready: false,
        });
    });

    describe('guests that fail or drop out', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        it('are shown to everyone as failed or gone at once', () => {
            const states: Array<SessionAssetSyncState | null> = [];
            const barrier = new HostAssetBarrier((state) => states.push(state));
            const names = ['Alex', 'Sam', 'Kai', 'Ana', 'Mia'];
            const { syncId } = prepareFor(barrier, names);
            const report = (
                peerId: string,
                update: Partial<AssetProgressUpdate> = {},
            ) =>
                barrier.handlePeerProgress(peerId, {
                    bytesDone: 0,
                    bytesTotal: 5000,
                    done: false,
                    syncId,
                    ...update,
                });
            const shown = () =>
                states.at(-1)?.peers.map((p) => p.error ?? p.peerId);
            for (const name of names) {
                report(name);
            }

            report('Alex', { done: true, error: 'Timed out' });
            expect(shown()).toEqual(['Timed out', 'Sam', 'Kai', 'Ana', 'Mia']);
            barrier.handlePeerDisconnected('Sam');
            expect(shown()).toEqual(['Timed out', 'Kai', 'Ana', 'Mia']);
            report('Kai', {
                done: true,
                error: 'Language server timed out',
                prepareFailed: true,
            });
            expect(shown()).toEqual(['Timed out', 'Ana', 'Mia']);

            vi.advanceTimersByTime(PEER_STALL_MS / 2);
            report('Ana');
            vi.advanceTimersByTime(PEER_STALL_MS / 2);
            expect(shown()).toEqual(['Timed out', 'Ana']);
            barrier.cancel();
        });

        it('starts without a guest that stays silent, and cancels its prepare', async () => {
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
                bytesDone: 0,
                bytesTotal: 0,
                done: true,
                syncId: prepMsg.syncId,
            });
            expect(await wait).toEqual({ ready: true });
        });
    });
});
