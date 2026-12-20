import type {
    ControlCommitResult,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { tokens } from '../design/tokens';
import {
    clearLocalControlsDiverged,
    commitSessionControl,
    isInMultiplayerSession,
    sendSessionLiveControl,
} from './sessionBridge';
import {
    resyncSessionModel,
    syncLocalPreviewToYjs,
} from './sessionEditorBinding';

const pendingAutoClaims = new Set<Promise<unknown>>();

export function trackPendingAutoClaim(promise: Promise<unknown>): void {
    pendingAutoClaims.add(promise);
    void promise.finally(() => {
        pendingAutoClaims.delete(promise);
    });
}

/**
 * Waits for the local edits on their way to the session, up to `timeoutMs`;
 * resolves whether they all arrived in time.
 */
export async function flushPendingAutoClaims(
    timeoutMs = 500,
): Promise<boolean> {
    if (pendingAutoClaims.size === 0) {
        return true;
    }
    const snapshot = [...pendingAutoClaims];
    return Promise.race([
        Promise.allSettled(snapshot).then(() => true),
        new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), timeoutMs),
        ),
    ]);
}

/**
 * End a control drag in a session. A preview the model holds lands in the
 * shared doc as one undo step; otherwise `intent` commits through the Host,
 * and a rejection drops the preview so the model shows the doc again.
 */
export function finishSessionControlDrag({
    bufferPath,
    intent,
    liveEnd,
    onApplied,
    onRejected,
    previewed,
}: {
    bufferPath: string;
    intent: SemanticControlIntent;
    /** The drag's final live event, telling peers it ended. */
    liveEnd?: SessionControlApplyEvent;
    /** Called when the Host applies `intent`. */
    onApplied?: (result: ControlCommitResult) => void;
    /** Called when the Host rejects `intent` for a reason other than `no-change`. */
    onRejected?: (result: ControlCommitResult) => void;
    /** Whether the model may hold a preview of this drag. */
    previewed: boolean;
}): void {
    const inSession = isInMultiplayerSession();
    if (liveEnd && inSession) {
        sendSessionLiveControl(liveEnd);
        clearLocalControlsDiverged();
    }
    if ((previewed && syncLocalPreviewToYjs(bufferPath)) || !inSession) {
        return;
    }
    void commitSessionControl(intent).then((res) => {
        if (res.applied) {
            onApplied?.(res);
        } else if (res.reason !== 'no-change') {
            if (previewed) {
                resyncSessionModel(bufferPath);
            }
            onRejected?.(res);
        }
    });
}

type ActiveSliderFlushHandler = () => void;
let activeSliderFlushHandler: ActiveSliderFlushHandler | null = null;

export function setActiveSliderFlushHandler(
    handler: ActiveSliderFlushHandler | null,
): void {
    activeSliderFlushHandler = handler;
}

/** Flush any in-progress local slider drag preview before running a patch. */
export function flushActiveSliderDrag(): void {
    activeSliderFlushHandler?.();
}

type RemoteUpdateListener = (bufferId: string) => void;
const remoteUpdateListeners = new Set<RemoteUpdateListener>();

export function subscribeRemoteBufferUpdate(
    listener: RemoteUpdateListener,
): () => void {
    remoteUpdateListeners.add(listener);
    return () => {
        remoteUpdateListeners.delete(listener);
    };
}

export function notifyRemoteBufferUpdate(bufferId: string): void {
    for (const listener of remoteUpdateListeners) {
        listener(bufferId);
    }
}

export function setSessionControlLock(
    bufferPath: string,
    controlId: string,
    locked: boolean,
): void {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return;
    }
    void api.session
        .setControlLock(bufferPath, controlId, locked)
        .catch(() => {});
}

export interface RemoteControlLockInfo {
    peerId: string;
    name: string;
    color: string;
}

/**
 * Returns the remote peer currently holding a lock on `(bufferPath, controlId)`,
 * or null if unlocked or held by the local user.
 */
export function getRemoteControlLock(
    snapshot: SessionSnapshot,
    bufferPath: string | null | undefined,
    controlId: string,
): RemoteControlLockInfo | null {
    if (snapshot.status !== 'connected' || !bufferPath) {
        return null;
    }
    const lock = snapshot.controlLocks?.[bufferPath]?.[controlId];
    if (!lock || lock.peerId === snapshot.selfId) {
        return null;
    }
    const peer = snapshot.peers.find((p) => p.id === lock.peerId);
    return {
        color: peer?.color ?? tokens.color.session.fallbackPeer,
        name: peer?.name ?? 'Peer',
        peerId: lock.peerId,
    };
}
