import {
    getSessionBridgeState,
    sendSessionLiveControl,
} from '../../session/sessionBridge';
import {
    finishSessionControlDrag,
    getRemoteControlLock,
    setSessionControlLock,
} from '../../session/sessionControlDrag';
import { resyncSessionModel } from '../../session/sessionEditorBinding';
import { LiveThrottle } from '../../session/liveThrottle';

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
 * The session slider drag the control panel has in flight. It holds the
 * control's lock, streams its value to peers, and is previewed in the model
 * until it lands in the shared doc.
 */
export class SliderDrags {
    /** The originating session slider during a drag, so an unmount commit
     *  triggered by switching tabs still targets the right buffer. */
    private session: SessionSliderDrag | null = null;
    /** Active control lock currently held by this user in a session. */
    private lock: { bufferPath: string; controlId: string } | null = null;
    /** Live mid-drag slider values streamed to peers. */
    private readonly liveSends = new LiveThrottle(sendLiveSlider);

    /** The session slider being dragged, or null. */
    get held(): SessionSliderDrag | null {
        return this.session;
    }

    clearLiveThrottle(): void {
        this.liveSends.clear();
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

    /** Drop the session drag's preview without committing it. */
    cancelSession(): void {
        this.clearLiveThrottle();
        const active = this.session;
        if (!active) {
            return;
        }
        this.session = null;
        resyncSessionModel(active.bufferPath);
    }

    flushSession(): void {
        this.clearLiveThrottle();
        const active = this.session;
        if (!active) {
            this.releaseLock();
            return;
        }
        this.session = null;
        finishSliderDrag(active, active.live);
        this.releaseLock(active.controlId);
    }

    /**
     * Commit a session drag on a different slider or buffer; returns whether
     * one was committed. A slider is the one under the drag when its lock is,
     * wherever peers' edits have moved its call.
     */
    flushStaleSession(
        callStart: number,
        bufferPath: string | null,
        controlId: string | null,
    ): boolean {
        const active = this.session;
        if (
            active &&
            (active.bufferPath !== bufferPath ||
                (controlId === null
                    ? active.callStart !== callStart
                    : active.controlId !== controlId))
        ) {
            this.flushSession();
            return true;
        }
        return false;
    }

    /** Follow the session snapshot: yield to a peer that won the lock, and forget locks on disconnect. */
    onSessionState(): void {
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
            this.cancelSession();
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
        this.session = drag;
        if (drag.live) {
            this.liveSends.queue(drag);
        }
    }

    /** A session slider gesture ended at `value`: land it and release the lock. */
    commitSession(value: LiveSliderValue, live: boolean, controlId: string) {
        this.clearLiveThrottle();
        this.session = null;
        finishSliderDrag(value, live);
        this.releaseLock(controlId);
    }

    /** Settle every drag state at the end of a gesture. */
    endGesture(): void {
        this.clearLiveThrottle();
        this.session = null;
        this.releaseLock();
    }
}
