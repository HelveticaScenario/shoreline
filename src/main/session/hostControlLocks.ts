import type {
    BufferControlLocks,
    SessionControlLock,
    SessionControlLocks,
} from '../../shared/sessionTypes';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';

/**
 * Safety TTL for an active control lock when no refresh/live update arrives.
 * Long drags refresh `since` automatically via live control events and periodic
 * heartbeats, while a dropped release message can never permanently wedge a control.
 */
export const CONTROL_LOCK_TTL_MS = 12_000;

/**
 * Authoritative Host store for ephemeral active control locks (sliders, mixer
 * faders/knobs). Treated symmetrically for Host and Guests: whichever peer
 * acquires a lock first owns it until release, disconnect, or TTL expiry.
 * Only `pruneExpired` removes an expired lock, so its caller can broadcast
 * every removal; until then reads treat the lock as gone.
 */
export class HostControlLockStore {
    private readonly byBuffer = new Map<
        string,
        Map<string, SessionControlLock>
    >();

    hasLocks(): boolean {
        return this.byBuffer.size > 0;
    }

    getSnapshot(): SessionControlLocks {
        const out: SessionControlLocks = {};
        for (const [bufferPath, locks] of this.byBuffer) {
            if (locks.size === 0) {
                continue;
            }
            const buf: BufferControlLocks = {};
            for (const [controlId, lock] of locks) {
                buf[controlId] = { ...lock };
            }
            out[bufferPath] = buf;
        }
        return out;
    }

    /**
     * Acquire or refresh a lock on `(bufferPath, controlId)` for `peerId`.
     * Returns `{ acquired, ownerPeerId, changed }`.
     */
    acquire(
        bufferPath: string,
        controlId: string,
        peerId: string,
        now = Date.now(),
    ): { acquired: boolean; ownerPeerId: string; changed: boolean } {
        let buf = this.byBuffer.get(bufferPath);
        const existing = buf?.get(controlId);
        if (existing) {
            const expired = now - existing.since > CONTROL_LOCK_TTL_MS;
            if (existing.peerId === peerId) {
                existing.since = now;
                return { acquired: true, changed: false, ownerPeerId: peerId };
            }
            if (!expired) {
                return {
                    acquired: false,
                    changed: false,
                    ownerPeerId: existing.peerId,
                };
            }
        }
        if (!buf) {
            buf = new Map();
            this.byBuffer.set(bufferPath, buf);
        }
        buf.set(controlId, { bufferPath, controlId, peerId, since: now });
        return { acquired: true, changed: true, ownerPeerId: peerId };
    }

    /** Refresh an existing lock's timestamp if currently owned by `peerId`. */
    refresh(
        bufferPath: string,
        controlId: string,
        peerId: string,
        now = Date.now(),
    ): void {
        const existing = this.byBuffer.get(bufferPath)?.get(controlId);
        if (existing && existing.peerId === peerId) {
            existing.since = now;
        }
    }

    /** Release `(bufferPath, controlId)` if owned by `peerId`. Returns whether state changed. */
    release(bufferPath: string, controlId: string, peerId: string): boolean {
        const buf = this.byBuffer.get(bufferPath);
        const existing = buf?.get(controlId);
        if (!existing || existing.peerId !== peerId) {
            return false;
        }
        buf!.delete(controlId);
        if (buf!.size === 0) {
            this.byBuffer.delete(bufferPath);
        }
        return true;
    }

    /** Release every lock held by `peerId` (e.g. on peer disconnect). */
    releaseAllForPeer(peerId: string): boolean {
        let changed = false;
        for (const [bufferPath, buf] of [...this.byBuffer]) {
            for (const [controlId, lock] of [...buf]) {
                if (lock.peerId === peerId) {
                    buf.delete(controlId);
                    changed = true;
                }
            }
            if (buf.size === 0) {
                this.byBuffer.delete(bufferPath);
            }
        }
        return changed;
    }

    /** True when another peer currently holds an unexpired lock on `(bufferPath, controlId)`. */
    isBlockedForPeer(
        bufferPath: string,
        controlId: string,
        peerId: string,
        now = Date.now(),
    ): boolean {
        const existing = this.byBuffer.get(bufferPath)?.get(controlId);
        if (!existing || now - existing.since > CONTROL_LOCK_TTL_MS) {
            return false;
        }
        return existing.peerId !== peerId;
    }

    /** Remove any locks whose TTL has elapsed. Returns true if anything was pruned. */
    pruneExpired(now = Date.now()): boolean {
        let changed = false;
        for (const [bufferPath, buf] of [...this.byBuffer]) {
            for (const [controlId, lock] of [...buf]) {
                if (now - lock.since > CONTROL_LOCK_TTL_MS) {
                    buf.delete(controlId);
                    changed = true;
                }
            }
            if (buf.size === 0) {
                this.byBuffer.delete(bufferPath);
            }
        }
        return changed;
    }

    deletePath(normalized: string): boolean {
        return deleteMapKeysUnder(this.byBuffer, normalized);
    }

    remapPath(oldNorm: string, newNorm: string): boolean {
        return remapMapKeys(this.byBuffer, oldNorm, newNorm, (buf, mapped) => {
            const remapped = new Map<string, SessionControlLock>();
            for (const [cid, lock] of buf) {
                remapped.set(cid, { ...lock, bufferPath: mapped });
            }
            return remapped;
        });
    }

    clear(): void {
        this.byBuffer.clear();
    }
}
