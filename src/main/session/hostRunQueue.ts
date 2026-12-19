import { matchesOrUnder } from './sessionPathMaps';

/** A session run waiting for its turn or running. */
export interface QueuedRun {
    readonly senderId: string;
    /** The normalized buffer path the run plays. */
    readonly path: string;
    /** Settles when every run requested before this one has finished. */
    readonly turn: Promise<void>;
    superseded: boolean;
}

interface Entry {
    run: QueuedRun;
    started: boolean;
    release: () => void;
}

/**
 * Orders session runs: one at a time, in request order, so each commits in
 * the order it was asked for. Runs from different senders never cancel each
 * other; a newer run from the same sender supersedes that sender's earlier
 * ones, waiting or running.
 */
export class RunQueue {
    private readonly entries: Entry[] = [];
    private tail: Promise<void> = Promise.resolve();

    /**
     * Queues a run of `path` for `senderId` behind every run already queued.
     * Returns the run and whether it superseded the running one, which the
     * caller then unblocks.
     */
    enqueue(
        senderId: string,
        path: string,
    ): { run: QueuedRun; supersededRunning: boolean } {
        const supersededRunning = this.supersede(
            (run) => run.senderId === senderId,
        );
        const previous = this.tail;
        let release!: () => void;
        this.tail = new Promise<void>((resolve) => {
            release = resolve;
        });
        const entry: Entry = {
            release,
            run: {
                path,
                senderId,
                superseded: false,
                turn: previous.then(() => {
                    entry.started = true;
                }),
            },
            started: false,
        };
        this.entries.push(entry);
        return { run: entry.run, supersededRunning };
    }

    /** Ends `run`'s turn, letting the next run start. */
    finish(run: QueuedRun): void {
        const index = this.entries.findIndex((e) => e.run === run);
        if (index === -1) {
            return;
        }
        const [entry] = this.entries.splice(index, 1);
        entry.release();
    }

    /** Supersedes every run. True when one was running. */
    supersedeAll(): boolean {
        return this.supersede(() => true);
    }

    /** Supersedes the runs of buffers at or under `normalized`. True when the running one was among them. */
    supersedeUnder(normalized: string): boolean {
        return this.supersede((run) => matchesOrUnder(run.path, normalized));
    }

    private supersede(matches: (run: QueuedRun) => boolean): boolean {
        let running = false;
        for (const entry of this.entries) {
            if (!entry.run.superseded && matches(entry.run)) {
                entry.run.superseded = true;
                running ||= entry.started;
            }
        }
        return running;
    }
}
