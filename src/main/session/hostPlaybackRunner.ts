import type { QueuedTrigger } from '@modular/core';
import type {
    SessionNeededEdit,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import { reportRunActivity } from '../runActivity';
import type { HostAssetBarrier } from './hostAssetBarrier';
import type { AssetFetch, HostAssetFetches } from './hostAssetFetches';
import type { HostAssetStore } from './hostAssetStore';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostFileStore } from './hostFileStore';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import { HostRunAssets } from './hostRunAssets';
import {
    CANCELLED,
    RunLine,
    type RunRequest,
    SupersededRun,
} from './hostRunLine';
import type { HostSlotClaims } from './hostSlotClaims';
import { type AskedRun, composeAsked } from './hostUpdate';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { matchesOrUnder } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostPlaybackRunnerDeps {
    bridge: SessionHostBridge;
    docs: WorkspaceDocStore;
    files: HostFileStore;
    playback: HostPlaybackController;
    assetStore: HostAssetStore;
    assetBarrier: HostAssetBarrier;
    assetFetches: HostAssetFetches;
    peerRegistry: HostPeerRegistry;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
}

/** A run whose guests download what it needs before it goes on. */
interface Fetching {
    kind: 'fetching';
    fetch: AssetFetch;
}

/** A run that was made from edits of one cancelled since. */
interface Outdated {
    kind: 'outdated';
}

/** What a run was found to play and read, for as long as that is what it plays. */
interface Checked {
    source: string | null;
    accessedAssets: readonly string[];
}

/**
 * Runs a buffer for every peer: composes what the performer's update plays,
 * validates it, holds a prepare barrier until every guest has the assets and
 * a staged patch, then commits. Performers' updates land one after another in
 * the order they asked; a newer one by the same performer, or a stop,
 * supersedes theirs. One whose assets a guest has yet to download lets the
 * others go first, and is composed again on what plays by then.
 */
export class HostPlaybackRunner {
    private readonly line = new RunLine();
    private readonly runAssets: HostRunAssets;
    private activeHostPrepareAc: AbortController | null = null;

    constructor(private readonly deps: HostPlaybackRunnerDeps) {
        this.runAssets = new HostRunAssets(deps.assetStore, deps.files);
    }

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.runAssets.clearUnindexed();
    }

    /** Supersedes every run and discards the staged patch. */
    cancelPending(): void {
        this.line.cancel(() => true);
        this.abortHostPrepare();
    }

    private abortHostPrepare(): void {
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    /**
     * Cancels the runs whose buffer is at or under `normalized`, which is
     * being renamed or deleted, and tells their performers.
     */
    cancelRunOn(normalized: string): void {
        const active = this.line.inFlight;
        this.line.cancel(
            ({ path }) => path !== null && matchesOrUnder(path, normalized),
            'The file was moved, renamed or deleted before your update could play. Update again.',
        );
        if (active?.isCancelled) {
            this.dropActive();
        }
    }

    /**
     * Cancels the update that `senderId` has on its way to a bar or a beat, or
     * else the one that waits there, whoever's it is. Returns whether one was
     * cancelled.
     */
    cancelQueued(senderId: string): boolean {
        const isOwn = (request: RunRequest) =>
            request.senderId === senderId && request.trigger !== 'Immediate';
        if (this.line.has(isOwn)) {
            const active = this.line.inFlight;
            this.line.cancel(isOwn);
            if (active?.isCancelled) {
                this.dropActive();
            }
            return true;
        }
        if (!this.deps.playback.cancelWaiting(senderId)) {
            return false;
        }
        this.deps.slotClaims.restoreCancelledRun();
        return true;
    }

    /** Cancels the run whose download is shown, or else the one being prepared. */
    cancelAssetSync(): boolean {
        const shown = this.deps.assetFetches.getShown()?.fetch;
        if (shown) {
            this.line.cancel(({ fetches }) => fetches.includes(shown));
            return true;
        }
        if (!this.isPreparing) {
            return false;
        }
        const active = this.line.inFlight;
        this.line.cancel((request) => request === active);
        this.abortHostPrepare();
        return this.deps.assetBarrier.cancel();
    }

    /** Whether the host or a guest is preparing a run. */
    private get isPreparing(): boolean {
        return (
            this.deps.assetBarrier.isActive() ||
            this.activeHostPrepareAc !== null
        );
    }

    private dropActive(): void {
        if (this.isPreparing) {
            this.abortHostPrepare();
            this.deps.assetBarrier.cancel();
        }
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
        const request = this.line.ask(senderId, trigger);
        const turn = this.line.join(request);
        const isCurrent = () => !this.deps.isDisposed() && !request.isCancelled;
        const assertCurrent = () => {
            if (!isCurrent()) {
                throw new SupersededRun();
            }
        };
        try {
            const normalized = normalizeRelativePath(bufferPath);
            request.path = normalized;
            // The run plays the text as it is here; what is typed while it
            // waits, validates and the guests prepare is for the next run.
            const source = await this.readBuffer(normalized, assertCurrent);
            const moment = this.deps.slotClaims.momentOf(normalized, source);
            const run = this.deps.playback.expectRun(normalized);
            request.asked = { moment, run };
            await turn;
            assertCurrent();
            const running = this.runInTurn(
                request,
                {
                    accepted,
                    moment,
                    normalized,
                    run,
                    senderId,
                    source,
                    trigger,
                },
                isCurrent,
                assertCurrent,
            );
            this.deps.bridge.onRunStarting?.(normalized, running);
            const result = await running;
            return result.kind === 'cancelled' ? request.cancelled() : result;
        } catch (err) {
            if (!isCurrent()) {
                return request.cancelled(err);
            }
            throw err;
        } finally {
            if (request.asked) {
                this.deps.slotClaims.forgetMoment(request.asked.moment);
                this.deps.playback.forgetRun(request.asked.run);
            }
            if (!request.isCancelled) {
                // A run it superseded leaves it what was being prepared.
                if (this.line.inFlight === request) {
                    this.dropActive();
                }
                this.line.finish(request);
            }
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

    /**
     * Runs `asked`, whose turn it is. While guests download what it needs, the
     * runs after it go first.
     */
    private async runInTurn(
        request: RunRequest,
        asked: AskedRun,
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<SessionPlaybackRunResult> {
        const checked: Checked = { accessedAssets: [], source: null };
        const fetched = new Set<string>();
        while (true) {
            const outcome = await this.runCurrent(
                asked,
                checked,
                fetched,
                isCurrent,
                assertCurrent,
            );
            if (outcome.kind === 'outdated') {
                continue;
            }
            if (outcome.kind !== 'fetching') {
                return outcome;
            }
            request.follow(outcome.fetch);
            this.line.leave(request);
            reportRunActivity({ kind: 'waitingForPeers' });
            const { error, ready } = await outcome.fetch.result;
            assertCurrent();
            if (error !== undefined) {
                throw new Error(error);
            }
            if (!ready) {
                return CANCELLED;
            }
            await this.line.join(request);
            assertCurrent();
        }
    }

    private async runCurrent(
        asked: AskedRun,
        checked: Checked,
        fetched: Set<string>,
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<SessionPlaybackRunResult | Fetching | Outdated> {
        const { deps } = this;
        const { normalized, run, senderId, source, trigger } = asked;
        const { cancels } = deps.playback;
        const update = composeAsked(asked);
        if (update.kind !== 'plays') {
            return update;
        }
        if (update.source !== checked.source) {
            run.plays(update.source);
            checked.accessedAssets = await deps.playback.validateRun(
                run,
                source,
            );
            checked.source = update.source;
            assertCurrent();
        }
        const { accessedAssets } = checked;
        const fetch = await this.fetchLacking(
            run.source,
            accessedAssets,
            fetched,
            assertCurrent,
        );
        if (fetch) {
            return { fetch, kind: 'fetching' };
        }

        await this.awaitLanding(normalized, trigger, assertCurrent);
        do {
            // Phase 1 (Prepare barrier): the host and every guest compile, build
            // Rust DSP modules and run `prepare_resources` on what the run plays,
            // fetching any asset still missing, BEFORE the host stamps
            // `originHostMs` / `atBar` and broadcasts the Phase 2 commit.
            if (deps.peerRegistry.guests.size > 0) {
                const outcome = await this.prepareGuests(
                    normalized,
                    run.source,
                    accessedAssets,
                    isCurrent,
                    assertCurrent,
                );
                if (outcome === 'cancelled') {
                    return CANCELLED;
                }
            }
            // A patch staged before another run landed takes its state from
            // what played before that, so everyone stages it again.
        } while (await this.awaitLanding(normalized, trigger, assertCurrent));

        if (deps.playback.cancels !== cancels) {
            return { kind: 'outdated' };
        }
        const command = deps.playback.finalizeRun(run, trigger, senderId);
        deps.slotClaims.settleCommittedRun(asked);
        return command;
    }

    /**
     * Has the guests that lack an asset of the run download it, once each.
     * Null when none does.
     */
    private async fetchLacking(
        source: string,
        accessedAssets: readonly string[],
        fetched: Set<string>,
        assertCurrent: () => void,
    ): Promise<AssetFetch | null> {
        const { assetFetches, peerRegistry } = this.deps;
        if (peerRegistry.guests.size === 0) {
            return null;
        }
        const entries = await this.runAssets.entriesOf(
            source,
            accessedAssets,
            assertCurrent,
        );
        const lacking = assetFetches.lacking(
            entries,
            peerRegistry.guests,
            fetched,
        );
        return lacking.size > 0
            ? assetFetches.start(entries, lacking, fetched)
            : null;
    }

    /**
     * Waits until the run that waits for its bar has landed, when a run of
     * `normalized` could not land with it. Returns whether it had to wait.
     */
    private async awaitLanding(
        normalized: string,
        trigger: QueuedTrigger,
        assertCurrent: () => void,
    ): Promise<boolean> {
        let hasWaited = false;
        while (true) {
            const landedMs = this.deps.playback.landingToAwaitMs(
                normalized,
                trigger,
            );
            if (landedMs === null) {
                return hasWaited;
            }
            hasWaited = true;
            reportRunActivity({ kind: 'waitingForBar' });
            await new Promise<void>((resolve) =>
                setTimeout(resolve, Math.max(1, landedMs - Date.now() + 1)),
            );
            assertCurrent();
        }
    }

    /**
     * Holds the prepare barrier: waits for every guest's assets and staged
     * patch alongside the host's own. Returns `'cancelled'` when the barrier
     * was cancelled without a failure.
     */
    private async prepareGuests(
        normalized: string,
        source: string,
        accessedAssets: readonly string[],
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<'ready' | 'cancelled'> {
        const { deps } = this;
        const entries = await this.runAssets.entriesOf(
            source,
            accessedAssets,
            assertCurrent,
        );
        const hostPrepareAc = new AbortController();
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = hostPrepareAc;
        const barrierPromise = deps.assetBarrier.prepare(
            normalized,
            entries,
            deps.peerRegistry.guests,
            source,
        );
        const hostPreparePromise = deps.bridge.prepareSessionPatch(
            normalized,
            source,
            entries,
            hostPrepareAc.signal,
        );
        // Once the host's own patch is staged, what is left is the guests'.
        void hostPreparePromise.then(
            () => {
                if (isCurrent() && deps.assetBarrier.isActive()) {
                    reportRunActivity({ kind: 'waitingForPeers' });
                }
            },
            () => {},
        );
        try {
            const [result] = await Promise.all([
                barrierPromise,
                hostPreparePromise.catch((err) => {
                    if (isCurrent()) {
                        deps.assetBarrier.cancel();
                    }
                    throw err;
                }),
            ]);
            if (result.ready) {
                assertCurrent();
                return 'ready';
            }
            if (result.error !== undefined) {
                throw new Error(result.error);
            }
            if (isCurrent()) {
                deps.bridge.discardPreparedSessionPatch();
            }
            return 'cancelled';
        } catch (err) {
            hostPrepareAc.abort();
            // A superseded run leaves the barrier and the staged
            // patch to the run that replaced it.
            if (isCurrent()) {
                deps.bridge.discardPreparedSessionPatch();
            }
            throw err;
        } finally {
            if (this.activeHostPrepareAc === hostPrepareAc) {
                this.activeHostPrepareAc = null;
            }
        }
    }
}
