import { useEffect, useRef, type RefObject } from 'react';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { fromSessionBufferPath } from './sessionBridge';
import type { YjsModelBinding } from './yjsModelBinding';

/** How long a released lock's commit has to land before its preview is dropped. */
const RELEASE_GRACE_MS = 250;

interface HeldLock {
    /** Resolved while the lock is held: a lock released by leaving the session has no workspace. */
    bufferId: string;
    controlId: string;
}

const lockKey = (relPath: string, controlId: string) =>
    `${relPath}\u0000${controlId}`;

/**
 * When a remote peer releases a control lock (a cancelled drag, an abrupt
 * disconnect) without a Yjs commit landing, drop that control's live preview
 * from the model after a brief grace window, keeping every other preview.
 * Pending drops outlive snapshot changes: a later snapshot (another peer's
 * claim, a join request) must not cancel one, so they are keyed by control
 * and cleared only when that control is locked again or on unmount. A peer
 * that leaves also settles the controls it moved without a lock.
 */
export function useRemoteLockPreviewResync(
    connected: boolean,
    snapshot: SessionSnapshot,
    bindingRef: RefObject<YjsModelBinding | null>,
): void {
    const prevLocksRef = useRef(new Map<string, HeldLock>());
    const pendingRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    useEffect(() => {
        const pending = pendingRef.current;
        return () => {
            for (const t of pending.values()) {
                clearTimeout(t);
            }
            pending.clear();
        };
    }, []);
    useEffect(() => {
        const current = new Map<string, HeldLock>();
        if (connected && snapshot.controlLocks) {
            for (const [relPath, locks] of Object.entries(
                snapshot.controlLocks,
            )) {
                for (const [controlId, lock] of Object.entries(locks)) {
                    if (lock.peerId !== snapshot.selfId) {
                        current.set(lockKey(relPath, controlId), {
                            bufferId: fromSessionBufferPath(relPath) ?? relPath,
                            controlId,
                        });
                    }
                }
            }
        }
        const pending = pendingRef.current;
        for (const key of current.keys()) {
            const t = pending.get(key);
            if (t) {
                clearTimeout(t);
                pending.delete(key);
            }
        }
        for (const [key, released] of prevLocksRef.current) {
            if (current.has(key) || pending.has(key)) {
                continue;
            }
            const { bufferId, controlId } = released;
            pending.set(
                key,
                setTimeout(() => {
                    pending.delete(key);
                    bindingRef.current?.revertPreview(bufferId, controlId);
                }, RELEASE_GRACE_MS),
            );
        }
        prevLocksRef.current = current;
    }, [bindingRef, connected, snapshot.controlLocks, snapshot.selfId]);

    const peerIdsRef = useRef<readonly string[]>([]);
    useEffect(() => {
        const ids = connected ? snapshot.peers.map((peer) => peer.id) : [];
        if (peerIdsRef.current.some((id) => !ids.includes(id))) {
            bindingRef.current?.settleUnlockedPreviews();
        }
        peerIdsRef.current = ids;
    }, [bindingRef, connected, snapshot.peers]);
}
