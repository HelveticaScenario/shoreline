/**
 * Applies session playback commands one after another, in the order they
 * arrive, so every run a peer must play reaches the engine: a run whose
 * session path has to open first holds the commands behind it until it is
 * open. Commands queued before a `reset` (entering or leaving a session) are
 * dropped.
 */
export class RemotePlaybackQueue {
    private tail: Promise<void> = Promise.resolve();
    private epoch = 0;

    /** Drops every command queued so far. */
    reset(): void {
        this.epoch += 1;
    }

    /**
     * Queues a command: once those before it are applied, `open` runs and
     * returns the opening it waits for, if any, then `apply` runs.
     */
    push(open: () => Promise<unknown> | null, apply: () => void): void {
        const epoch = this.epoch;
        this.tail = this.tail.then(async () => {
            if (epoch !== this.epoch) {
                return;
            }
            await open()?.catch(() => {});
            if (epoch === this.epoch) {
                apply();
            }
        });
    }
}
