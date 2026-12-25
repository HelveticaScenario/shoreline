import { useEffect, useRef, type RefObject } from 'react';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { fromSessionBufferPath } from './sessionBridge';
import type { YjsModelBinding } from './yjsModelBinding';

interface HeldLock {
    /** Resolved while the lock is held: a lock released by leaving the session has no workspace. */
    bufferId: string;
    controlId: string;
}

/**
 * Settle the live previews of controls peers have let go of. A control's lock
 * is released by its holder, or when the holder leaves. A panel holds no lock,
 * so every panel's preview settles once any peer leaves.
 */
export function useRemoteLockPreviewResync(
    connected: boolean,
    snapshot: SessionSnapshot,
    bindingRef: RefObject<YjsModelBinding | null>,
): void {
    const heldRef = useRef(new Map<string, HeldLock>());
    useEffect(() => {
        const held = new Map<string, HeldLock>();
        if (connected && snapshot.controlLocks) {
            for (const [relPath, locks] of Object.entries(
                snapshot.controlLocks,
            )) {
                for (const [controlId, lock] of Object.entries(locks)) {
                    if (lock.peerId !== snapshot.selfId) {
                        held.set(`${relPath}\u0000${controlId}`, {
                            bufferId: fromSessionBufferPath(relPath) ?? relPath,
                            controlId,
                        });
                    }
                }
            }
        }
        for (const [key, released] of heldRef.current) {
            if (!held.has(key)) {
                const { bufferId, controlId } = released;
                bindingRef.current?.settlePreview(bufferId, controlId);
            }
        }
        heldRef.current = held;
    }, [bindingRef, connected, snapshot.controlLocks, snapshot.selfId]);

    const peerIdsRef = useRef<readonly string[]>([]);
    useEffect(() => {
        const ids = connected ? snapshot.peers.map((peer) => peer.id) : [];
        if (peerIdsRef.current.some((id) => !ids.includes(id))) {
            bindingRef.current?.settlePanelPreviews();
        }
        peerIdsRef.current = ids;
    }, [bindingRef, connected, snapshot.peers]);
}
