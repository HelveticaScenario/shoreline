/**
 * Who a run is for. Each lane has one run waiting at most: a run ends the
 * waiting run of its own lane only, so a song's cue and a user's run never
 * end each other.
 */
export type RunLane = 'user' | 'song';

interface WaitingRun {
    queued: boolean;
    ended: AbortController;
    /** The control changes made since it started, in order. */
    changes: (() => void)[];
}

/**
 * Orders the runs of patches. A run waits for its patch to compile, and what
 * the user does meanwhile counts: a stop, a newer run of its lane or another
 * workspace ends it, and a control moved while it waits keeps its new value
 * after it.
 */
export class PatchRuns {
    /** The run of each lane that waits for its patch to compile. */
    private readonly waiting = new Map<RunLane, WaitingRun>();

    constructor(private readonly workspace: () => string | null) {}

    /**
     * Compiles with `compile`, then runs what it gave with `apply`. Null when
     * something ended the run first, which aborts the signal `compile` gets so
     * that it settles at once. `queued` runs start at a bar or a beat.
     */
    async run<C, R>(
        queued: boolean,
        compile: (signal: AbortSignal) => Promise<C>,
        apply: (compiled: C) => R,
        lane: RunLane = 'user',
    ): Promise<R | null> {
        this.end(lane);
        const run: WaitingRun = {
            changes: [],
            ended: new AbortController(),
            queued,
        };
        this.waiting.set(lane, run);
        const root = this.workspace();
        const compiled = await compile(run.ended.signal);
        if (this.waiting.get(lane) !== run) {
            return null;
        }
        this.waiting.delete(lane);
        if (this.workspace() !== root) {
            return null;
        }
        const result = apply(compiled);
        for (const change of run.changes) {
            try {
                change();
            } catch {
                // The new patch may not have the control.
            }
        }
        return result;
    }

    /** Ends the run that waits in every lane. */
    cancel(): void {
        for (const lane of [...this.waiting.keys()]) {
            this.end(lane);
        }
    }

    /** Ends the runs that wait, if they would start at a bar or a beat. */
    cancelQueued(): void {
        for (const [lane, run] of [...this.waiting]) {
            if (run.queued) {
                this.end(lane);
            }
        }
    }

    /** Makes a control change, and makes it again once each waiting run is in. */
    change(apply: () => void): void {
        apply();
        for (const run of this.waiting.values()) {
            run.changes.push(apply);
        }
    }

    private end(lane: RunLane): void {
        this.waiting.get(lane)?.ended.abort();
        this.waiting.delete(lane);
    }
}
