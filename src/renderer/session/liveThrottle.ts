import { isInMultiplayerSession } from './sessionBridge';

/** Minimum interval between live best-effort control values streamed to peers (~30 Hz). */
export const LIVE_CONTROL_THROTTLE_MS = 33;

/**
 * Leading and trailing throttle for a gesture's live values: the first value
 * goes out at once, then at most one per interval, always the latest. Values
 * are sent only while in a session.
 */
export class LiveThrottle<T> {
    private lastSentAt = 0;
    private pending: T | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly send: (value: T) => void) {}

    queue(value: T): void {
        const now = Date.now();
        const elapsed = now - this.lastSentAt;
        if (elapsed >= LIVE_CONTROL_THROTTLE_MS && this.timer === null) {
            this.lastSentAt = now;
            this.pending = null;
            this.send(value);
            return;
        }
        this.pending = value;
        if (this.timer === null) {
            this.timer = setTimeout(
                () => this.flush(),
                Math.max(1, LIVE_CONTROL_THROTTLE_MS - elapsed),
            );
        }
    }

    /** Send the value waiting for the interval now, if there is one. */
    flush(): void {
        const pending = this.pending;
        this.clear();
        if (pending === null || !isInMultiplayerSession()) {
            return;
        }
        this.lastSentAt = Date.now();
        this.send(pending);
    }

    /** Drop the value waiting for the interval. */
    clear(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.pending = null;
    }
}
