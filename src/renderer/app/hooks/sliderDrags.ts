import {
    clearLocalControlsDiverged,
    fromSessionBufferPath,
    getSessionBridgeState,
    isInMultiplayerSession,
    sendSessionLiveControl,
    setControlDragActive,
} from '../../session/sessionBridge';
import {
    finishSessionControlDrag,
    getRemoteControlLock,
    setSessionControlLock,
} from '../../session/sessionControlDrag';
import {
    resyncSessionModel,
    syncLocalPreviewToYjs,
} from '../../session/sessionEditorBinding';

/** Minimum interval between live best-effort slider updates streamed to peers (~30 Hz). */
const LIVE_SLIDER_THROTTLE_MS = 33;

interface LiveSliderValue {
    bufferPath: string;
    group: string[];
    label: string;
    value: number;
}

export interface SessionSliderDrag extends LiveSliderValue {
    callStart: number;
    controlId: string;
    live: boolean;
}

/** Whether a peer other than this user holds the lock on `controlId`. */
export function isRemotelyLocked(
    bufferPath: string,
    controlId: string,
): boolean {
    return Boolean(
        getRemoteControlLock(
            getSessionBridgeState().snapshot,
            bufferPath,
            controlId,
        ),
    );
}

/** Land a session slider drag's final `value` in the shared doc. */
function finishSliderDrag(
    { bufferPath, group, label, value }: LiveSliderValue,
    live: boolean,
) {
    finishSessionControlDrag({
        bufferPath,
        intent: {
            bufferPath,
            codeOnly: !live || undefined,
            group,
            kind: 'slider',
            label,
            value,
        },
        liveEnd: live
            ? {
                  bufferPath,
                  group,
                  kind: 'slider',
                  label,
                  live: false,
                  value,
              }
            : undefined,
        previewed: true,
    });
}

function sendLiveSlider({ bufferPath, group, label, value }: LiveSliderValue) {
    sendSessionLiveControl({
        bufferPath,
        group,
        kind: 'slider',
        label,
        live: true,
        value,
    });
}

/**
 * The slider drags the control panel has in flight: a solo drag previewed in
 * the model until it commits to the doc, or a session drag that holds the
 * control's lock and streams its value to peers.
 */
export class SliderDrags {
    /** An active solo slider drag preview, so tab switches / patch runs commit it once. */
    private solo: { bufferId: string; callStart: number } | null = null;
    /** The originating session slider during a drag, so an unmount commit
     *  triggered by switching tabs still targets the right buffer. */
    private session: SessionSliderDrag | null = null;
    /** Active control lock currently held by this user in a session. */
    private lock: { bufferPath: string; controlId: string } | null = null;
    /** Leading+trailing throttle state for live mid-drag slider streaming. */
    private lastSentAt = 0;
    private pending: LiveSliderValue | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    clearLiveThrottle(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.pending = null;
    }

    private queueLiveSend(value: LiveSliderValue): void {
        const now = Date.now();
        const elapsed = now - this.lastSentAt;
        if (elapsed >= LIVE_SLIDER_THROTTLE_MS && this.timer === null) {
            this.lastSentAt = now;
            this.pending = null;
            sendLiveSlider(value);
            return;
        }
        this.pending = value;
        if (this.timer === null) {
            const wait = Math.max(1, LIVE_SLIDER_THROTTLE_MS - elapsed);
            this.timer = setTimeout(() => {
                this.timer = null;
                const pending = this.pending;
                this.pending = null;
                if (!pending || !isInMultiplayerSession()) {
                    return;
                }
                this.lastSentAt = Date.now();
                sendLiveSlider(pending);
            }, wait);
        }
    }

    acquireLock(bufferPath: string, controlId: string): void {
        const current = this.lock;
        if (
            current &&
            current.bufferPath === bufferPath &&
            current.controlId === controlId
        ) {
            return;
        }
        if (current) {
            setSessionControlLock(current.bufferPath, current.controlId, false);
        }
        this.lock = { bufferPath, controlId };
        setSessionControlLock(bufferPath, controlId, true);
    }

    releaseLock(controlId?: string): void {
        const current = this.lock;
        if (!current) {
            return;
        }
        if (controlId !== undefined && current.controlId !== controlId) {
            return;
        }
        this.lock = null;
        setSessionControlLock(current.bufferPath, current.controlId, false);
    }

    private endSessionDrag(): void {
        if (this.session) {
            this.session = null;
            setControlDragActive(false);
        }
    }

    /** Drop the session drag's preview without committing it. */
    cancelSession(endDrag: () => void): void {
        this.clearLiveThrottle();
        const active = this.session;
        if (!active) {
            return;
        }
        this.session = null;
        setControlDragActive(false);
        clearLocalControlsDiverged();
        endDrag();
        resyncSessionModel(active.bufferPath);
    }

    flushSolo(): void {
        const active = this.solo;
        if (!active) {
            return;
        }
        this.solo = null;
        syncLocalPreviewToYjs(active.bufferId);
    }

    flushSession(): void {
        this.clearLiveThrottle();
        const active = this.session;
        if (!active) {
            this.releaseLock();
            return;
        }
        this.session = null;
        setControlDragActive(false);
        finishSliderDrag(active, active.live);
        this.releaseLock(active.controlId);
    }

    /** Commit a solo drag on a different slider or buffer than `callStart` in `bufferId`. */
    flushStaleSolo(
        callStart: number,
        bufferId: string | null,
        bufferPath: string | null,
    ): void {
        const active = this.solo;
        if (
            active &&
            (active.callStart !== callStart ||
                active.bufferId !== bufferId ||
                bufferPath !== null)
        ) {
            this.flushSolo();
        }
    }

    /** Commit a session drag on a different slider or buffer; returns whether one was committed. */
    flushStaleSession(callStart: number, bufferPath: string | null): boolean {
        const active = this.session;
        if (
            active &&
            (active.callStart !== callStart || active.bufferPath !== bufferPath)
        ) {
            this.flushSession();
            return true;
        }
        return false;
    }

    /** Whether a remote update to `bufferId` lands in the buffer under the session drag. */
    sessionDragTouches(bufferId: string): boolean {
        const active = this.session;
        if (!active) {
            return false;
        }
        const activeAbs = fromSessionBufferPath(active.bufferPath);
        return bufferId === activeAbs || bufferId === active.bufferPath;
    }

    /** Follow the session snapshot: yield to a peer that won the lock, and forget locks on disconnect. */
    onSessionState(endDrag: () => void): void {
        const { snapshot } = getSessionBridgeState();
        const active = this.session;
        if (
            active &&
            getRemoteControlLock(snapshot, active.bufferPath, active.controlId)
        ) {
            // Another peer won the lock race on the Host: cancel our local
            // preview cleanly without committing or releasing their lock.
            if (
                this.lock?.controlId === active.controlId &&
                this.lock.bufferPath === active.bufferPath
            ) {
                this.lock = null;
            }
            this.cancelSession(endDrag);
        }
        if (snapshot.status !== 'connected') {
            this.clearLiveThrottle();
            this.lock = null;
        }
    }

    dispose(): void {
        this.clearLiveThrottle();
        this.releaseLock();
    }

    /** A session slider moved: hold its lock and stream a live value to peers. */
    moveSession(drag: SessionSliderDrag): void {
        this.acquireLock(drag.bufferPath, drag.controlId);
        if (!this.session) {
            setControlDragActive(true);
        }
        this.session = drag;
        if (drag.live) {
            this.queueLiveSend(drag);
        }
    }

    /** A session slider gesture ended at `value`: land it and release the lock. */
    commitSession(value: LiveSliderValue, live: boolean, controlId: string) {
        this.clearLiveThrottle();
        this.endSessionDrag();
        finishSliderDrag(value, live);
        this.releaseLock(controlId);
    }

    /** A solo slider previewed in the model: track the drag, or commit it on release. */
    trackSolo(move: boolean, bufferId: string, callStart: number): void {
        if (move) {
            this.solo = { bufferId, callStart };
        } else {
            this.solo = null;
            syncLocalPreviewToYjs(bufferId);
        }
    }

    /** Settle every drag state at the end of a gesture. */
    endGesture(): void {
        this.clearLiveThrottle();
        this.endSessionDrag();
        this.solo = null;
        this.releaseLock();
    }
}
