import type { UpdateOutcome } from '@modular/core';

/** The buffer a patch runs from: its path identity (`getBufferId`), which
 *  every consumer compares against the active buffer's, and its stable id,
 *  which survives saves and renames. */
export interface RunningBuffer {
    bufferId: string | null;
    sourceId: string | null;
}

export const NOT_RUNNING: RunningBuffer = { bufferId: null, sourceId: null };

/** A run the audio thread has yet to apply. */
export interface PendingRun<T> {
    updateId: number;
    /** The slots a slot run sent, each firing alone; null for a whole run. */
    sentSlots: readonly string[] | null;
    running: RunningBuffer;
    payload: T;
}

/** What settling a pending run asks of the screen. */
export type RunSettlement<T> =
    /** The newest run to play: show it, holding back `heldSlots`, which
     *  still wait to fire, at what they played before. */
    | { kind: 'show'; run: PendingRun<T>; heldSlots: ReadonlySet<string> }
    /** A run that fired after a newer one was shown: its `firedSlots` play
     *  as it has them. */
    | { kind: 'late'; run: PendingRun<T>; firedSlots: readonly string[] }
    /** A run that never plays; `running` names the buffer the running
     *  marker goes back to, or is null when a newer run keeps it. */
    | { kind: 'cancel'; run: PendingRun<T>; running: RunningBuffer | null };

/**
 * The runs waiting on the audio thread, each settled on its own from the
 * engine's outcomes, so a run queued for a later bar never holds back or
 * replaces one that lands sooner. The screen shows the newest run that
 * played; an older one firing later only commits its own slots.
 */
export class PendingRuns<T> {
    private runs: PendingRun<T>[] = [];
    private shown: { updateId: number; running: RunningBuffer } = {
        running: NOT_RUNNING,
        updateId: -1,
    };

    get size(): number {
        return this.runs.length;
    }

    ids(): number[] {
        return this.runs.map((run) => run.updateId);
    }

    add(run: PendingRun<T>): void {
        this.runs.push(run);
    }

    /**
     * Notes a run shown as soon as it committed, and returns the slots
     * that still wait to fire in older runs. The slots it `sent` replace
     * theirs in the engine's queue, so none of those is held.
     */
    showNow(
        updateId: number | undefined,
        running: RunningBuffer,
        sent: readonly string[] = [],
    ): ReadonlySet<string> {
        const id = updateId ?? this.shown.updateId;
        this.shown = { running, updateId: id };
        const held = this.waitingBefore(id);
        for (const slot of sent) {
            held.delete(slot);
        }
        return held;
    }

    /** The newest run waiting that is newer than the one shown, which
     *  plays next unless it is cancelled; null when none is. */
    newestWaiting(): PendingRun<T> | null {
        let newest: PendingRun<T> | null = null;
        for (const run of this.runs) {
            if (run.updateId > (newest?.updateId ?? this.shown.updateId)) {
                newest = run;
            }
        }
        return newest;
    }

    /** Drops every run, returning them, and forgets what was shown. */
    clear(): PendingRun<T>[] {
        const dropped = this.runs;
        this.runs = [];
        this.shown = { running: NOT_RUNNING, updateId: -1 };
        return dropped;
    }

    settle(outcomes: readonly UpdateOutcome[]): RunSettlement<T>[] {
        const settlements: RunSettlement<T>[] = [];
        const byId = [...outcomes].sort((a, b) => a.updateId - b.updateId);
        for (const outcome of byId) {
            const run = this.runs.find((r) => r.updateId === outcome.updateId);
            if (!run || outcome.status === 'pending') {
                continue;
            }
            this.runs = this.runs.filter((r) => r !== run);
            if (outcome.status === 'applied') {
                settlements.push(this.applied(run, outcome.firedSlots));
            } else {
                settlements.push({
                    kind: 'cancel',
                    run,
                    running: this.markerAfterCancel(run),
                });
            }
        }
        return settlements;
    }

    private applied(
        run: PendingRun<T>,
        firedSlots: readonly string[],
    ): RunSettlement<T> {
        if (run.updateId < this.shown.updateId) {
            return { firedSlots, kind: 'late', run };
        }
        this.shown = { running: run.running, updateId: run.updateId };
        // A slot this run fired replaced an older run's update to it in the
        // engine's queue, so it plays this run's text whoever else sent it.
        const heldSlots = this.waitingBefore(run.updateId);
        for (const slot of run.sentSlots ?? []) {
            heldSlots.add(slot);
        }
        for (const slot of firedSlots) {
            heldSlots.delete(slot);
        }
        return { heldSlots, kind: 'show', run };
    }

    /** The marker for the newest run left, when `cancelled` was the newest. */
    private markerAfterCancel(cancelled: PendingRun<T>): RunningBuffer | null {
        let newest = this.shown;
        for (const run of this.runs) {
            if (run.updateId > newest.updateId) {
                newest = run;
            }
        }
        return cancelled.updateId > newest.updateId ? newest.running : null;
    }

    /** The slots sent by runs older than `updateId` that have yet to fire. */
    private waitingBefore(updateId: number): Set<string> {
        const waiting = new Set<string>();
        for (const run of this.runs) {
            if (run.updateId < updateId) {
                for (const slot of run.sentSlots ?? []) {
                    waiting.add(slot);
                }
            }
        }
        return waiting;
    }
}
