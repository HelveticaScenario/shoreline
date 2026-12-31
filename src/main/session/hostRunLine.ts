import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackRunResult } from '../../shared/sessionTypes';
import type { AssetFetch } from './hostAssetFetches';
import type { AskedRun } from './hostUpdate';

export const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** Unwinds a run that a newer run, a stop or the session's end superseded. */
export class SupersededRun extends Error {
    constructor() {
        super('Playback run superseded');
    }
}

/** An update a performer asked for that has not settled. */
export class RunRequest {
    path: string | null = null;
    /** The text it is of and the run that comes of it, once that is read. */
    asked: Pick<AskedRun, 'moment' | 'run'> | null = null;
    isCancelled = false;
    /**
     * The download it waits for, or that of an update it superseded, whose
     * files it may need too.
     */
    fetches: readonly AssetFetch[] = [];
    /** What to tell its performer, if they did not cancel it themselves. */
    private cancelReason: string | null = null;

    constructor(
        readonly senderId: string,
        readonly trigger: QueuedTrigger,
    ) {}

    cancel(reason: string | null): void {
        this.isCancelled = true;
        this.cancelReason = reason;
    }

    /** Waits for `fetch` alone, which has joined what it shares with the others. */
    follow(fetch: AssetFetch | null): void {
        const replaced = this.fetches;
        this.fetches = fetch ? [fetch] : [];
        replaced.forEach((each) => each.cancel());
    }

    /** What it settles to once cancelled, or the error that says why. */
    cancelled(cause?: unknown): SessionPlaybackRunResult {
        if (this.cancelReason !== null) {
            throw new Error(this.cancelReason, { cause });
        }
        return CANCELLED;
    }
}

interface Place {
    readonly request: RunRequest;
    readonly left: Promise<void>;
    readonly leave: () => void;
}

/**
 * The updates that have not settled, and the line in which they land one after
 * another. One that waits for a download steps out of the line meanwhile.
 */
export class RunLine {
    private requests: RunRequest[] = [];
    private places: Place[] = [];

    /** The request whose turn it is. */
    get inFlight(): RunRequest | null {
        return this.places.at(0)?.request ?? null;
    }

    /**
     * A new request, in the place of those the same performer has. It takes
     * over their downloads.
     */
    ask(senderId: string, trigger: QueuedTrigger): RunRequest {
        const request = new RunRequest(senderId, trigger);
        const superseded = this.take((each) => each.senderId === senderId);
        request.fetches = superseded.flatMap(({ fetches }) => fetches);
        superseded.forEach((each) => each.cancel(null));
        this.requests.push(request);
        return request;
    }

    /** Whether a request that `isMeant` names has not settled. */
    has(isMeant: (request: RunRequest) => boolean): boolean {
        return this.requests.some(isMeant);
    }

    /** Joins the end of the line, and resolves once it is the request's turn. */
    async join(request: RunRequest): Promise<void> {
        const earlier = this.places.map(({ left }) => left);
        const { promise: left, resolve: leave } = Promise.withResolvers<void>();
        this.places.push({ leave, left, request });
        await Promise.all(earlier);
    }

    /** Lets those after `request` go on. */
    leave(request: RunRequest): void {
        this.places
            .filter((place) => place.request === request)
            .forEach((place) => place.leave());
        this.places = this.places.filter((place) => place.request !== request);
    }

    /** Drops a request that has settled. */
    finish(request: RunRequest): void {
        this.take((each) => each === request);
        request.follow(null);
    }

    /** Cancels the requests that `isMeant` names, and what they download. */
    cancel(
        isMeant: (request: RunRequest) => boolean,
        reason: string | null = null,
    ): void {
        for (const request of this.take(isMeant)) {
            request.cancel(reason);
            request.follow(null);
        }
    }

    private take(isMeant: (request: RunRequest) => boolean): RunRequest[] {
        const meant = this.requests.filter(isMeant);
        this.requests = this.requests.filter((each) => !meant.includes(each));
        meant.forEach((request) => this.leave(request));
        return meant;
    }
}
