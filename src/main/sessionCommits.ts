import type { SessionPlaybackCommand } from '../shared/sessionTypes';

/**
 * How long a forwarded run may take to reach `DSL_EXECUTE` before it counts
 * as lost (the window reloaded, or no window took it), and how long staging
 * waits for the runs before it at most.
 */
const LOST_AFTER_MS = 2_000;

/**
 * The session runs handed to the renderer that it has yet to commit, by
 * command `seq`. Each run commits only once every run forwarded before it
 * has, so a burst of runs (a joiner's welcome) never cancels itself. The next
 * run's patch is staged only once they are in: a staged patch plans against
 * the slots the update ledger holds, and staging discards the patch staged
 * before it, which an earlier run still on its way would commit.
 */
export class SessionCommits {
    /** Forwarded runs, by seq: who sent each, and whether its `DSL_EXECUTE` started. */
    private readonly runs = new Map<
        number,
        { senderId: string; started: boolean }
    >();
    private readonly waiters = new Set<() => void>();

    /** Notes `command` going to the renderer; a stop drops every run before it. */
    forwarded(command: SessionPlaybackCommand): void {
        if (command.kind === 'run') {
            this.runs.set(command.seq, {
                senderId: command.senderId,
                started: false,
            });
        } else {
            this.clear();
        }
    }

    /** The peer who sent forwarded run `seq`, while it waits or commits. */
    senderOf(seq: number | undefined): string | undefined {
        return seq === undefined ? undefined : this.runs.get(seq)?.senderId;
    }

    /** Forgets every forwarded run, as leaving the session does. */
    clear(): void {
        this.runs.clear();
        this.wake();
    }

    /**
     * Runs `execute`, the `DSL_EXECUTE` of forwarded run `seq` (undefined for
     * a run of this peer's own), once every run forwarded before it has
     * committed or failed.
     */
    async commit<T>(
        seq: number | undefined,
        execute: () => Promise<T>,
    ): Promise<T> {
        if (seq === undefined) {
            return execute();
        }
        const run = this.runs.get(seq);
        if (run) {
            run.started = true;
        }
        try {
            await this.wait((earlier) => earlier < seq, false);
            return await execute();
        } finally {
            this.runs.delete(seq);
            this.wake();
        }
    }

    /**
     * Settles once no forwarded run waits, or after `LOST_AFTER_MS` at most.
     * A run that has not reached `DSL_EXECUTE` by then counts as lost.
     */
    idle(): Promise<void> {
        return this.wait(() => true, true);
    }

    /**
     * Settles once no forwarded run `blocks`. After `LOST_AFTER_MS` the
     * blocking runs that never started are forgotten, and a `capped` wait
     * settles whatever still runs.
     */
    private wait(
        blocks: (seq: number) => boolean,
        capped: boolean,
    ): Promise<void> {
        const blocked = () => [...this.runs.keys()].some(blocks);
        if (!blocked()) {
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            const finish = () => {
                clearTimeout(timer);
                this.waiters.delete(check);
                resolve();
            };
            const check = () => {
                if (!blocked()) {
                    finish();
                }
            };
            const timer = setTimeout(() => {
                for (const [seq, { started }] of this.runs) {
                    if (!started && blocks(seq)) {
                        this.runs.delete(seq);
                    }
                }
                if (capped) {
                    finish();
                }
                this.wake();
            }, LOST_AFTER_MS);
            this.waiters.add(check);
        });
    }

    private wake(): void {
        for (const check of [...this.waiters]) {
            check();
        }
    }
}
