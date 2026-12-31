import type { QueuedTrigger } from '@modular/core';
import type {
    SessionCancelRunResult,
    SessionNeededEdit,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import { reportRunActivity } from '../runActivity';
import type { ComingRun } from './comingRun';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostPlaybackController } from './hostPlayback';
import { HostRunPrepare, type HostRunPrepareDeps } from './hostRunPrepare';
import type { HostSlotClaims } from './hostSlotClaims';
import { type AskedRun, composeAsked } from './hostUpdate';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { RunRequest } from './runRequest';
import { matchesOrUnder } from './sessionPathMaps';
import type { WorkspaceDocStore } from './workspaceDoc';

/** Someone's update that will not play, as someone else cancelled. */
export interface DroppedRun {
    readonly senderId: string;
    readonly cancelledBy: string;
}

export interface HostPlaybackRunnerDeps extends HostRunPrepareDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
    /** Its edits are pending again. */
    onRunDropped: (run: DroppedRun) => void;
}

const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** Unwinds a run that a newer run, a stop or the session's end superseded. */
class SupersededRun extends Error {
    constructor() {
        super('Playback run superseded');
    }
}

/** A run that waits for its bar, as it was asked for. */
interface LandedRun extends AskedRun {
    /** Whether what it plays was playing already. */
    readonly changesNothing: boolean;
}

/**
 * Whether the update of `queued` plays the same without `senderId`'s runs. It
 * does if those change nothing, or if someone else then switched to another
 * buffer than the one that plays now, which plays whole.
 */
function playsWithout(
    senderId: string,
    queued: readonly LandedRun[],
    playingPath: string | null,
): boolean {
    const runs = queued.filter(
        (each) => each.senderId !== senderId || !each.changesNothing,
    );
    if (runs.every((each) => each.senderId !== senderId)) {
        return runs.length > 0;
    }
    const path = runs.at(-1)!.run.bufferPath;
    const last = runs.findLastIndex(({ run }) => run.bufferPath !== path) + 1;
    return (
        path !== playingPath &&
        runs.slice(last).every((each) => each.senderId !== senderId)
    );
}

/**
 * Runs a buffer for every peer: composes what the performer's update plays,
 * validates it, holds a prepare barrier until every guest has the assets and
 * a staged patch, then commits. Performers' updates land one after another in
 * the order they asked; a newer one by the same performer, or a stop,
 * supersedes theirs.
 */
export class HostPlaybackRunner {
    private readonly prepare: HostRunPrepare;
    /** In the order asked for; the first is the one in flight. */
    private requests: readonly RunRequest[] = [];
    /** What was asked for in each run that waits for its bar. */
    private readonly landed = new WeakMap<ComingRun, LandedRun>();

    constructor(private readonly deps: HostPlaybackRunnerDeps) {
        this.prepare = new HostRunPrepare(deps);
    }

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.prepare.clearUnindexed();
    }

    /** Supersedes every run and discards the staged patch. */
    cancelPending(): void {
        this.cancel(() => true);
        this.prepare.cancel();
    }

    /**
     * Cancels the runs whose buffer is at or under `normalized`, which is
     * being renamed or deleted, and tells their performers. One queued again
     * for them goes on in a file that `isRenamed`.
     */
    cancelRunOn(normalized: string, isRenamed = false): void {
        const isUnder = ({ path }: RunRequest) =>
            path !== null && matchesOrUnder(path, normalized);
        this.cancel(
            (each) =>
                isUnder(each) && !(isRenamed && each.cancelledBy !== null),
            'The file was moved, renamed or deleted before your update could play. Update again.',
        );
        const active = this.requests.at(0);
        if (active && isUnder(active)) {
            this.startOver(active);
        }
    }

    /**
     * Cancels `senderId`'s updates that play at a bar or a beat, whether one
     * is still on its way or waits for that. Everyone else's stay: what waits
     * is queued again without `senderId`'s, before anything on its way.
     */
    cancelQueued(senderId: string): SessionCancelRunResult {
        const count = this.requests.length;
        this.cancel(
            (each) =>
                each.senderId === senderId && each.trigger !== 'Immediate',
        );
        const isCancelled = this.requests.length < count;
        const outcome = this.takeBack(senderId);
        return isCancelled && outcome === 'none' ? 'cancelled' : outcome;
    }

    /** Takes `senderId`'s runs out of the update that waits for its bar. */
    private takeBack(senderId: string): SessionCancelRunResult {
        const { playback, slotClaims } = this.deps;
        const queued = playback
            .getQueuedRuns()
            .flatMap((run) => this.landed.get(run) ?? []);
        const others = queued.filter((each) => each.senderId !== senderId);
        if (others.length === queued.length) {
            return 'none';
        }
        if (playsWithout(senderId, queued, playback.before!.bufferPath)) {
            playback.keepQueuedRuns(others.map(({ run }) => run));
            return 'cancelled';
        }
        if (!playback.canCancel()) {
            return 'late';
        }
        playback.cancelQueued(senderId);
        const asks = this.requests.flatMap(({ asked }) => asked ?? []);
        const moments = slotClaims.settleCancelledRuns(
            new Set([...others, ...asks].map(({ moment }) => moment)),
        );
        const active = this.requests.at(0);
        for (const asked of asks) {
            asked.moment = moments.get(asked.moment) ?? asked.moment;
        }
        const again = others.map((asked): AskedRun => ({
            accepted: asked.accepted,
            moment: moments.get(asked.moment) ?? asked.moment,
            run: playback.expectRun(asked.run.bufferPath, asked.run.again()),
            senderId: asked.senderId,
            source: asked.source,
            trigger: asked.trigger,
        }));
        const requests = again.map((asked) =>
            RunRequest.again(asked, senderId),
        );
        this.requests = [...requests, ...this.requests];
        if (active) {
            this.startOver(active);
        }
        this.begin();
        requests.forEach((request, i) => {
            void this.queueAgain(request, again[i], senderId);
        });
        return 'cancelled';
    }

    /** Queues a run that was taken back with someone else's, or tells its performer. */
    private async queueAgain(
        request: RunRequest,
        asked: AskedRun,
        cancelledBy: string,
    ): Promise<void> {
        const { isDisposed, onRunDropped } = this.deps;
        const isQueued = await this.runAsked(request, asked).then(
            ({ kind }) => kind !== 'needs',
            (err) => {
                console.warn('[session] an update could not wait:', err);
                return false;
            },
        );
        if (!isQueued && !isDisposed()) {
            onRunDropped({ cancelledBy, senderId: asked.senderId });
        }
    }

    /** Has `request`, the one in flight, start over once it is first in line. */
    private startOver(request: RunRequest): void {
        request.startOver();
        this.prepare.cancel();
        this.begin();
    }

    /** Lets the first request go on. */
    private begin(): void {
        this.requests.at(0)?.begin();
    }

    /** Cancels the update being prepared for everyone. */
    cancelAssetSync(senderId: string): boolean {
        const active = this.requests.at(0);
        if (!active || !this.prepare.isActive()) {
            return false;
        }
        this.cancel((request) => request === active);
        const { cancelledBy } = active;
        if (cancelledBy !== null && active.senderId !== senderId) {
            this.deps.onRunDropped({
                cancelledBy: senderId,
                senderId: active.senderId,
            });
        }
        return true;
    }

    private cancel(
        isMeant: (request: RunRequest) => boolean,
        reason?: string,
    ): void {
        const active = this.requests.at(0);
        const meant = this.requests.filter(isMeant);
        this.requests = this.requests.filter((each) => !meant.includes(each));
        meant.forEach((request) => request.cancel(reason));
        if (active?.isCancelled && this.prepare.isActive()) {
            this.prepare.cancel();
        }
        this.begin();
    }

    /**
     * Settles to the committed command, to the edits of others it needs, or to
     * `cancelled` once the run is superseded or its asset sync is cancelled; a
     * superseded run reports no error whatever it threw. Rejects only for a
     * real failure, or when its file is moved, renamed or deleted. It plays the
     * edits of others that it needs once they are all `accepted`.
     */
    async run(
        bufferPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        accepted: readonly SessionNeededEdit[] = [],
    ): Promise<SessionPlaybackRunResult> {
        const request = new RunRequest(senderId, trigger);
        this.supersede(senderId);
        this.requests = [...this.requests, request];
        this.begin();
        try {
            const normalized = normalizeRelativePath(bufferPath);
            request.path = normalized;
            // The run plays the text as it is here; what is typed while it
            // waits, validates and the guests prepare is for the next run.
            const source = await this.readBuffer(normalized, () =>
                this.assertLive(request),
            );
            request.asked = {
                accepted,
                moment: this.deps.slotClaims.momentOf(normalized, source),
                run: this.deps.playback.expectRun(normalized),
                senderId,
                source,
                trigger,
            };
        } catch (err) {
            this.finish(request);
            if (!this.isLive(request)) {
                return request.cancelled(err);
            }
            throw err;
        }
        return this.runAsked(request, request.asked);
    }

    /** Cancels `senderId`'s runs for a newer one, which takes over what is being prepared. */
    private supersede(senderId: string): void {
        const isTheirs = (each: RunRequest) => each.senderId === senderId;
        const superseded = this.requests.filter(isTheirs);
        this.requests = this.requests.filter((each) => !isTheirs(each));
        superseded.forEach((each) => each.cancel());
    }

    private isLive(request: RunRequest): boolean {
        return !this.deps.isDisposed() && !request.isCancelled;
    }

    private assertLive(request: RunRequest): void {
        if (!this.isLive(request)) {
            throw new SupersededRun();
        }
    }

    /** Lets the requests after `request` go on, unless it was cancelled. */
    private finish(request: RunRequest): void {
        if (request.isCancelled) {
            return;
        }
        // A run it superseded leaves it what was being prepared.
        if (this.requests.at(0) === request && this.prepare.isActive()) {
            this.prepare.cancel();
        }
        this.requests = this.requests.filter((each) => each !== request);
        this.begin();
    }

    /**
     * Runs `asked` once it is first in line, and again from there each time it
     * starts over.
     */
    private async runAsked(
        request: RunRequest,
        asked: AskedRun,
    ): Promise<SessionPlaybackRunResult> {
        const { bridge, playback, slotClaims } = this.deps;
        let hasLanded = false;
        try {
            while (true) {
                await request.isFirst;
                this.assertLive(request);
                const { attempt } = request;
                const isCurrent = () =>
                    this.isLive(request) && request.attempt === attempt;
                try {
                    const running = this.runCurrent(
                        asked,
                        request.cancelledBy !== null,
                        isCurrent,
                    );
                    bridge.onRunStarting?.(asked.run.bufferPath, running);
                    const result = await running;
                    hasLanded = result.kind === 'run';
                    if (hasLanded || isCurrent()) {
                        return result;
                    }
                } catch (err) {
                    if (isCurrent()) {
                        throw err;
                    }
                }
                this.assertLive(request);
            }
        } catch (err) {
            if (!this.isLive(request)) {
                return request.cancelled(err);
            }
            throw err;
        } finally {
            if (!hasLanded) {
                slotClaims.forgetMoment(asked.moment);
                playback.forgetRun(asked.run);
            }
            this.finish(request);
        }
    }

    private async readBuffer(
        normalized: string,
        assertCurrent: () => void,
    ): Promise<string> {
        const { controlQueue, docs, files } = this.deps;
        await controlQueue.drain();
        assertCurrent();
        let source = docs.getContent(normalized);
        if (source === null) {
            const loaded = await files.loadFile(normalized);
            assertCurrent();
            source = docs.getContent(normalized) ?? loaded.content;
        }
        return source;
    }

    /** `isAgain` marks a run that is queued again, which lands only if it changes something. */
    private async runCurrent(
        asked: AskedRun,
        isAgain: boolean,
        isCurrent: () => boolean,
    ): Promise<SessionPlaybackRunResult> {
        const { peerRegistry, playback, slotClaims } = this.deps;
        const { run, senderId, source, trigger } = asked;
        const assertCurrent = () => {
            if (!isCurrent()) {
                throw new SupersededRun();
            }
        };
        const update = composeAsked(asked);
        if (update.kind !== 'plays') {
            return update;
        }
        run.plays(update.source);
        const isPlaying = () =>
            playback.playingSource(run.bufferPath) === run.source;
        if (isAgain && isPlaying()) {
            return CANCELLED;
        }
        const accessedAssets = await playback.validateRun(run, source);
        assertCurrent();

        // Phase 1 (Prepare barrier): the host and every guest fetch missing
        // assets, compile, build Rust DSP modules and run `prepare_resources`
        // on what the run plays BEFORE the host stamps `originHostMs` / `atBar`
        // and broadcasts the Phase 2 commit.
        if (peerRegistry.guests.size > 0) {
            const outcome = await this.prepare.prepare(
                run.bufferPath,
                run.source,
                accessedAssets,
                isCurrent,
                assertCurrent,
            );
            if (outcome === 'cancelled') {
                return CANCELLED;
            }
        }
        await this.awaitResetSwitch(run.bufferPath, trigger, assertCurrent);

        const changesNothing = isPlaying();
        const command = playback.finalizeRun(run, trigger, senderId);
        slotClaims.settleCommittedRun(asked);
        this.landed.set(run, { ...asked, changesNothing });
        return command;
    }

    /**
     * Waits until a pending transport-resetting switch to `normalized` has
     * landed when the run could not land with it, so it commits in the
     * restarted transport's bars.
     */
    private async awaitResetSwitch(
        normalized: string,
        trigger: QueuedTrigger,
        assertCurrent: () => void,
    ): Promise<void> {
        while (true) {
            const landingMs = this.deps.playback.resetSwitchLandingMs(
                normalized,
                trigger,
            );
            if (landingMs === null) {
                return;
            }
            reportRunActivity({ kind: 'waitingForBar' });
            await new Promise<void>((resolve) =>
                setTimeout(resolve, Math.max(1, landingMs - Date.now() + 1)),
            );
            assertCurrent();
        }
    }
}
