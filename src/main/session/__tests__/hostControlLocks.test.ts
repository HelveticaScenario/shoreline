import { describe, expect, it } from 'vitest';
import { CONTROL_LOCK_TTL_MS, HostControlLockStore } from '../hostControlLocks';

describe('HostControlLockStore', () => {
    it('acquires, blocks conflicting peers symmetrically, refreshes, and releases', () => {
        const store = new HostControlLockStore();
        const now = 10_000;

        // Peer A acquires lock
        expect(
            store.acquire('main.sl', 'slider:Cutoff', 'peer-a', now),
        ).toEqual({
            acquired: true,
            changed: true,
            ownerPeerId: 'peer-a',
        });
        expect(
            store.isBlockedForPeer('main.sl', 'slider:Cutoff', 'peer-a', now),
        ).toBe(false);
        expect(
            store.isBlockedForPeer('main.sl', 'slider:Cutoff', 'peer-b', now),
        ).toBe(true);

        // Peer B cannot steal an active lock
        expect(
            store.acquire('main.sl', 'slider:Cutoff', 'peer-b', now + 500),
        ).toEqual({
            acquired: false,
            changed: false,
            ownerPeerId: 'peer-a',
        });

        // Peer B cannot release Peer A's lock
        expect(store.release('main.sl', 'slider:Cutoff', 'peer-b')).toBe(false);
        expect(
            store.isBlockedForPeer(
                'main.sl',
                'slider:Cutoff',
                'peer-b',
                now + 500,
            ),
        ).toBe(true);

        // Peer A re-acquiring refreshes the TTL so long drags stay alive
        expect(
            store.acquire(
                'main.sl',
                'slider:Cutoff',
                'peer-a',
                now + CONTROL_LOCK_TTL_MS - 100,
            ),
        ).toEqual({ acquired: true, changed: false, ownerPeerId: 'peer-a' });
        expect(
            store.isBlockedForPeer(
                'main.sl',
                'slider:Cutoff',
                'peer-b',
                now + CONTROL_LOCK_TTL_MS + 500,
            ),
        ).toBe(true);

        // Peer A releases -> Peer B can now acquire
        expect(store.release('main.sl', 'slider:Cutoff', 'peer-a')).toBe(true);
        expect(store.release('main.sl', 'slider:Cutoff', 'peer-a')).toBe(false);
        expect(
            store.acquire('main.sl', 'slider:Cutoff', 'peer-b', now + 20_000),
        ).toEqual({
            acquired: true,
            changed: true,
            ownerPeerId: 'peer-b',
        });
    });

    it('lets the owner take back an expired lock that no other peer took', () => {
        const store = new HostControlLockStore();
        const now = 10_000;
        store.acquire('main.sl', 'slider:Cutoff', 'peer-a', now);
        const stillFor = now + CONTROL_LOCK_TTL_MS + 1_000;
        store.pruneExpired(stillFor);
        expect(
            store.acquire('main.sl', 'slider:Cutoff', 'peer-a', stillFor),
        ).toEqual({ acquired: true, changed: true, ownerPeerId: 'peer-a' });
        expect(
            store.isBlockedForPeer(
                'main.sl',
                'slider:Cutoff',
                'peer-b',
                stillFor + 1,
            ),
        ).toBe(true);
    });

    it('auto-expires stale locks after TTL and cleans up on disconnect, rename, and delete', () => {
        const store = new HostControlLockStore();
        const t0 = 1_000;

        store.acquire('songs/a.sl', 'slider:Cutoff', 'peer-a', t0);
        store.acquire('songs/a.sl', 'mixer:bass:gain', 'peer-b', t0);

        // Disconnect peer-a releases only peer-a's locks
        expect(store.releaseAllForPeer('peer-a')).toBe(true);
        expect(store.getSnapshot()['songs/a.sl']).toEqual({
            'mixer:bass:gain': {
                bufferPath: 'songs/a.sl',
                controlId: 'mixer:bass:gain',
                peerId: 'peer-b',
                since: t0,
            },
        });

        // Rename remaps buffer paths
        expect(store.remapPath('songs/a.sl', 'songs/b.sl')).toBe(true);
        expect(store.getSnapshot()['songs/a.sl']).toBeUndefined();
        expect(
            store.getSnapshot()['songs/b.sl']?.['mixer:bass:gain']?.bufferPath,
        ).toBe('songs/b.sl');

        // An expired lock stops blocking at once, but stays in the snapshot
        // until `pruneExpired` removes it and reports the change to broadcast.
        const expiredAt = t0 + CONTROL_LOCK_TTL_MS + 1;
        expect(
            store.isBlockedForPeer(
                'songs/b.sl',
                'mixer:bass:gain',
                'peer-c',
                expiredAt,
            ),
        ).toBe(false);
        expect(store.hasLocks()).toBe(true);
        expect(store.pruneExpired(expiredAt)).toBe(true);
        expect(store.hasLocks()).toBe(false);
        expect(store.getSnapshot()).toEqual({});

        // Delete removes all locks under a directory/file
        store.acquire('dir/sub.sl', 'slider:Res', 'peer-c', t0);
        expect(store.deletePath('dir')).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });
});
