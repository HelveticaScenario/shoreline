import type {
    BufferControlLocks,
    SessionControlLock,
    SessionControlLocks,
} from '../../shared/sessionTypes';
import { matchesOrUnder, remapPath } from './hostPlayback';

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
 */
export class HostControlLockStore {
    private readonly byBuffer = new Map<
        string,
        Map<string, SessionControlLock>
    >();

    getSnapshot(now = Date.now()): SessionControlLocks {
        this.pruneExpired(now);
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
        const buf = this.byBuffer.get(bufferPath);
        const existing = buf?.get(controlId);
        if (!existing) {
            return false;
        }
        if (now - existing.since > CONTROL_LOCK_TTL_MS) {
            buf!.delete(controlId);
            if (buf!.size === 0) {
                this.byBuffer.delete(bufferPath);
            }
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
        let changed = false;
        for (const path of [...this.byBuffer.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.byBuffer.delete(path);
                changed = true;
            }
        }
        return changed;
    }

    remapPath(oldNorm: string, newNorm: string): boolean {
        let changed = false;
        const next = new Map<string, Map<string, SessionControlLock>>();
        for (const [path, buf] of this.byBuffer) {
            const mapped = remapPath(path, oldNorm, newNorm);
            if (mapped !== path) {
                changed = true;
                const remappedBuf = new Map<string, SessionControlLock>();
                for (const [cid, lock] of buf) {
                    remappedBuf.set(cid, { ...lock, bufferPath: mapped });
                }
                next.set(mapped, remappedBuf);
            } else {
                next.set(path, buf);
            }
        }
        if (changed) {
            this.byBuffer.clear();
            for (const [k, v] of next) {
                this.byBuffer.set(k, v);
            }
        }
        return changed;
    }

    clear(): void {
        this.byBuffer.clear();
    }
}
