import { useEffect, useRef, type RefObject } from 'react';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { fromSessionBufferPath } from './sessionBridge';
import type { YjsModelBinding } from './yjsModelBinding';

/**
 * If a remote peer releases a control lock (e.g. cancelled drag or abrupt
 * disconnect) without a Yjs commit landing, reconcile any lingering live code
 * preview back to authoritative Y.Doc text after a brief grace window.
 * Pending resyncs outlive snapshot changes: a later snapshot (another peer's
 * claim, a join request) must not cancel one, so they are keyed by path and
 * cleared only when that path is locked again or on unmount.
 */
export function useRemoteLockPreviewResync(
    connected: boolean,
    snapshot: SessionSnapshot,
    bindingRef: RefObject<YjsModelBinding | null>,
): void {
    const prevRemoteLockPathsRef = useRef(new Set<string>());
    const pendingResyncsRef = useRef(
        new Map<string, ReturnType<typeof setTimeout>>(),
    );
    useEffect(() => {
        const pending = pendingResyncsRef.current;
        return () => {
            for (const t of pending.values()) {
                clearTimeout(t);
            }
            pending.clear();
        };
    }, []);
    useEffect(() => {
        const currentRemotePaths = new Set<string>();
        if (connected && snapshot.controlLocks) {
            for (const [relPath, locks] of Object.entries(
                snapshot.controlLocks,
            )) {
                for (const lock of Object.values(locks)) {
                    if (lock.peerId !== snapshot.selfId) {
                        currentRemotePaths.add(relPath);
                        break;
                    }
                }
            }
        }
        const pending = pendingResyncsRef.current;
        for (const path of currentRemotePaths) {
            const t = pending.get(path);
            if (t) {
                clearTimeout(t);
                pending.delete(path);
            }
        }
        for (const prevPath of prevRemoteLockPathsRef.current) {
            if (currentRemotePaths.has(prevPath) || pending.has(prevPath)) {
                continue;
            }
            const absPath = fromSessionBufferPath(prevPath) ?? prevPath;
            pending.set(
                prevPath,
                setTimeout(() => {
                    pending.delete(prevPath);
                    const binding = bindingRef.current;
                    if (binding?.hasPreview(absPath)) {
                        binding.resyncModel(absPath);
                    }
                }, 250),
            );
        }
        prevRemoteLockPathsRef.current = currentRemotePaths;
    }, [bindingRef, connected, snapshot.controlLocks, snapshot.selfId]);
}
