import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackRunResult } from '../../shared/sessionTypes';
import type { AskedRun } from './hostUpdate';

/** An update a performer asked for that has not settled. */
export class RunRequest {
    /** The buffer it is of, until `asked` has it. */
    private named: string | null = null;
    /** What it runs, once its buffer is read. */
    asked: AskedRun | null = null;
    /** Counts the times it started over on what plays by then. */
    attempt = 0;
    isCancelled = false;
    /** What to tell its performer, if they did not cancel it themselves. */
    private cancelReason: string | null = null;
    private turn = Promise.withResolvers<void>();

    constructor(
        readonly senderId: string,
        readonly trigger: QueuedTrigger,
        /**
         * Who took it back with their own update, for one that is queued again
         * and that its performer no longer waits for.
         */
        readonly cancelledBy: string | null = null,
    ) {}

    static again(asked: AskedRun, cancelledBy: string): RunRequest {
        const request = new RunRequest(
            asked.senderId,
            asked.trigger,
            cancelledBy,
        );
        request.asked = asked;
        return request;
    }

    get path(): string | null {
        return this.asked?.run.bufferPath ?? this.named;
    }

    set path(path: string) {
        this.named = path;
    }

    /** Resolves once it is the first in line. */
    get isFirst(): Promise<void> {
        return this.turn.promise;
    }

    begin(): void {
        this.turn.resolve();
    }

    startOver(): void {
        this.attempt += 1;
        this.turn = Promise.withResolvers();
    }

    cancel(reason: string | null = null): void {
        this.isCancelled = true;
        this.cancelReason = reason;
        this.turn.resolve();
    }

    /** What it settles to once cancelled, or the error that says why. */
    cancelled(cause?: unknown): SessionPlaybackRunResult {
        if (this.cancelReason !== null) {
            throw new Error(this.cancelReason, { cause });
        }
        return { kind: 'cancelled' };
    }
}
