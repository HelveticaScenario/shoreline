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
     * Compiles with `compile`, then runs what it gave with `apply`. Null as
     * soon as something ends the run first, whatever `compile` then comes to;
     * the signal it gets aborts. `queued` runs start at a bar or a beat.
     * `compile` begins before the run that waits ends, so a download both
     * need carries on.
     */
    async run<C, R>(
        queued: boolean,
        compile: (signal: AbortSignal) => Promise<C>,
        apply: (compiled: C) => R,
    ): Promise<R | null> {
        const run = { ended: new AbortController(), queued };
        const { signal } = run.ended;
        const compiling = compile(signal);
        this.cancel();
        this.waiting = run;
        const root = this.workspace();
        const ended = new Promise<null>((resolve) => {
            signal.addEventListener('abort', () => resolve(null));
        });
        const outcome = await Promise.race([
            ended,
            compiling.then((compiled) => ({ compiled })),
        ]);
        if (!outcome || this.waiting !== run) {
            return null;
        }
        const { changes } = this;
        this.cancel();
        if (this.workspace() !== root) {
            return null;
        }
        const result = apply(outcome.compiled);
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
