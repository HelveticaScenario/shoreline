export const PING_INTERVAL_MS = 5000;

/** Pings in a row left unanswered before a process counts as stuck. */
export const MAX_MISSED_PINGS = 3;

/**
 * Pings a process until stopped, and calls `onStuck` once it has ignored
 * {@link MAX_MISSED_PINGS} in a row. Counting pings rather than time means
 * waking the computer from sleep misses one at most.
 */
export class LivenessPing {
    private timer: ReturnType<typeof setInterval> | null = null;
    private lastSent = 0;
    private lastAnswered = 0;

    constructor(
        private readonly send: (id: number) => void,
        private readonly onStuck: () => void,
    ) {}

    start(): void {
        this.stop();
        this.lastAnswered = this.lastSent;
        this.timer = setInterval(() => {
            if (this.lastSent - this.lastAnswered >= MAX_MISSED_PINGS) {
                this.stop();
                this.onStuck();
                return;
            }
            this.lastSent++;
            this.send(this.lastSent);
        }, PING_INTERVAL_MS);
    }

    answer(id: number): void {
        this.lastAnswered = Math.max(this.lastAnswered, id);
    }

    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}
