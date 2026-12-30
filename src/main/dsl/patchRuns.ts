/**
 * Orders the runs of patches. A run waits for its patch to compile, and what
 * the user does meanwhile counts: a stop, a newer run or another workspace
 * ends it, and a control moved while it waits keeps its new value after it.
 */
export class PatchRuns {
    /** The run that waits for its patch to compile. */
    private waiting: { queued: boolean; ended: AbortController } | null = null;
    /** The control changes made since, in order. */
    private changes: (() => void)[] = [];

    constructor(private readonly workspace: () => string | null) {}

    /**
     * Compiles with `compile`, then runs what it gave with `apply`. Null when
     * something ended the run first, however `compile` settles then: that
     * aborts the signal it gets, so that it settles soon. `queued` runs start
     * at a bar or a beat.
     */
    async run<C, R>(
        queued: boolean,
        compile: (signal: AbortSignal) => Promise<C>,
        apply: (compiled: C) => R,
    ): Promise<R | null> {
        this.cancel();
        const run = { ended: new AbortController(), queued };
        this.waiting = run;
        const root = this.workspace();
        let compiled: C;
        try {
            compiled = await compile(run.ended.signal);
        } catch (error) {
            if (run.ended.signal.aborted) {
                return null;
            }
            throw error;
        }
        if (this.waiting !== run) {
            return null;
        }
        const { changes } = this;
        this.cancel();
        if (this.workspace() !== root) {
            return null;
        }
        const result = apply(compiled);
        for (const change of changes) {
            try {
                change();
            } catch {
                // The new patch may not have the control.
            }
        }
        return result;
    }

    /** Ends the run that waits. */
    cancel(): void {
        this.waiting?.ended.abort();
        this.waiting = null;
        this.changes = [];
    }

    /** Ends the run that waits, if it would start at a bar or a beat. */
    cancelQueued(): void {
        if (this.waiting?.queued) {
            this.cancel();
        }
    }

    /** Makes a control change, and makes it again once a waiting run is in. */
    change(apply: () => void): void {
        apply();
        if (this.waiting) {
            this.changes.push(apply);
        }
    }
}
