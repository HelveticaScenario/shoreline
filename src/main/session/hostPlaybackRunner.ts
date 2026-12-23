import type { QueuedTrigger } from '@modular/core';
import type {
    SessionCancelRunResult,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import { reportRunActivity } from '../runActivity';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostPlaybackController } from './hostPlayback';
import { HostRunPrepare, type HostRunPrepareDeps } from './hostRunPrepare';
import type { PreparedRun } from './hostRunScope';
import type { HostSlotClaims } from './hostSlotClaims';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { ownBuffer } from './ownBuffer';
import { matchesOrUnder } from './sessionPathMaps';
import type { WorkspaceDocStore } from './workspaceDoc';

/** Someone's update that a cancel stopped from playing, whole or in part. */
export interface DroppedRun {
    readonly senderId: string;
    readonly cancelledBy: string;
    readonly isPartial: boolean;
}

export interface HostPlaybackRunnerDeps extends HostRunPrepareDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
    /** Its edits that will not play are pending again. */
    onRunDropped: (run: DroppedRun) => void;
}

/** A run being prepared. */
interface RunRequest {
    /** Null for the one that queues runs again, which is several people's. */
    readonly senderId: string | null;
    readonly trigger: QueuedTrigger | null;
    /** The buffer it plays. */
    bufferPath: string;
    /** Counts the times it started over on a changed baseline. */
    attempt: number;
}

/** A run's merge, ready for the guests to prepare. */
interface MergedRun {
    readonly accessedAssets: readonly string[];
    readonly bufferPath: string;
    readonly prepared: PreparedRun;
    readonly senderId: string;
    readonly trigger: QueuedTrigger;
}

const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** Unwinds a run that a newer run, a stop or the session's end superseded. */
class SupersededRun extends Error {
    constructor() {
        super('Playback run superseded');
    }
}

/**
 * Runs a buffer for every peer: scopes the run by slot claims, validates it,
 * holds a prepare barrier until every guest has the assets and a staged
 * patch, then commits. A newer run or a stop supersedes a run in flight.
 */
export class HostPlaybackRunner {
    private readonly prepare: HostRunPrepare;
    /** The run in flight, while one is. */
    private request: RunRequest | null = null;
    /** Who last cancelled an update that held someone else's run. */
    private cancelledBy = '';

    constructor(private readonly deps: HostPlaybackRunnerDeps) {
        this.prepare = new HostRunPrepare(deps);
    }

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.prepare.clearUnindexed();
    }

    /** Supersedes any run in flight, on every peer preparing it. */
    cancelPending(): void {
        this.request = null;
        this.deps.playback.forgetPrepared();
        this.prepare.cancel();
    }

    /**
     * Cancels the run in flight when its buffer is at or under `normalized`,
     * which is being renamed or deleted.
     */
    cancelRunOn(normalized: string): void {
        if (
            this.request === null ||
            !matchesOrUnder(this.request.bufferPath, normalized)
        ) {
            return;
        }
        this.cancelPending();
        this.queueOwed();
    }

    /**
     * Cancels `senderId`'s updates, whether one is still being prepared or
     * waits for its bar. Everyone else's stay: a queued update that held
     * theirs too is queued again without `senderId`'s, and a run in flight
     * starts over without them.
     */
    cancelQueued(senderId: string): SessionCancelRunResult {
        const { onRunDropped, playback, slotClaims } = this.deps;
        let isCancelled = false;
        if (
            this.request?.senderId === senderId &&
            this.request.trigger !== 'Immediate'
        ) {
            this.cancelPending();
            isCancelled = true;
        }
        const { changed, outcome, stranded } = playback.cancelQueued(senderId);
        if (changed) {
            this.cancelledBy = senderId;
            slotClaims.settleCancelledRun();
            if (this.request) {
                this.request.attempt += 1;
                playback.forgetPrepared();
                this.prepare.cancel();
            }
            const kept = playback.getOwed()?.senderIds;
            for (const id of stranded) {
                onRunDropped({
                    cancelledBy: senderId,
                    isPartial: kept?.includes(id) ?? false,
                    senderId: id,
                });
            }
        }
        this.queueOwed();
        return isCancelled && outcome === 'none' ? 'cancelled' : outcome;
    }

    /** Queues the runs a cancelled update held for others again. */
    private queueOwed(): void {
        const { isDisposed, playback } = this.deps;
        const owed = playback.getOwed();
        if (this.request || !owed || isDisposed()) {
            return;
        }
        const request: RunRequest = {
            attempt: 0,
            bufferPath: owed.bufferPath,
            senderId: null,
            trigger: null,
        };
        void this.runRequest(request, () => this.mergeOwed(request)).catch(
            (err) => {
                if (playback.getOwed()) {
                    console.warn('[session] an update could not wait:', err);
                }
                this.dropOwed(this.cancelledBy);
            },
        );
    }

    /** Gives up on the owed runs, and tells whoever made them. */
    private dropOwed(cancelledBy: string): void {
        const { onRunDropped, playback } = this.deps;
        const owed = playback.getOwed();
        playback.forgetOwed();
        for (const senderId of owed?.senderIds ?? []) {
            onRunDropped({ cancelledBy, isPartial: false, senderId });
        }
    }

    /** Cancels the update being prepared for everyone. */
    cancelAssetSync(cancelledBy: string): boolean {
        if (!this.prepare.isActive()) {
            return false;
        }
        const isRequeue = this.request?.senderId === null;
        this.cancelPending();
        if (isRequeue) {
            this.dropOwed(cancelledBy);
        } else {
            this.queueOwed();
        }
        return true;
    }

    /**
     * Settles to the committed command, or to `cancelled` once the run is
     * superseded or its asset sync is cancelled; a superseded run reports no
     * error whatever it threw. Rejects only for a real failure.
     */
    async run(
        rawPath: string,
        trigger: QueuedTrigger,
        senderId: string,
    ): Promise<SessionPlaybackRunResult> {
        const bufferPath = normalizeRelativePath(rawPath);
        return this.runRequest(
            { attempt: 0, bufferPath, senderId, trigger },
            (assertCurrent) =>
                this.mergeText(bufferPath, trigger, senderId, assertCurrent),
        );
    }

    /**
     * Runs what `merge` makes, from the start again each time the baseline
     * changes under it.
     */
    private async runRequest(
        request: RunRequest,
        merge: (assertCurrent: () => void) => Promise<MergedRun>,
    ): Promise<SessionPlaybackRunResult> {
        this.request = request;
        const isLatest = () =>
            !this.deps.isDisposed() && this.request === request;
        try {
            while (true) {
                const { attempt } = request;
                const isCurrent = () =>
                    isLatest() && attempt === request.attempt;
                try {
                    const result = await this.runAttempt(
                        merge,
                        isCurrent,
                        request.senderId === null,
                    );
                    if (result !== CANCELLED || isCurrent()) {
                        return result;
                    }
                } catch (err) {
                    if (isCurrent()) {
                        throw err;
                    }
                }
                if (!isLatest()) {
                    return CANCELLED;
                }
            }
        } finally {
            if (this.request === request) {
                this.request = null;
                this.deps.playback.forgetPrepared();
                if (request.senderId !== null) {
                    this.queueOwed();
                }
            }
        }
    }

    private async runAttempt(
        merge: (assertCurrent: () => void) => Promise<MergedRun>,
        isCurrent: () => boolean,
        isRequeue: boolean,
    ): Promise<SessionPlaybackRunResult> {
        const { deps } = this;
        const assertCurrent = () => {
            if (!isCurrent()) {
                throw new SupersededRun();
            }
        };
        await deps.controlQueue.drain();
        assertCurrent();
        const { accessedAssets, bufferPath, prepared, senderId, trigger } =
            await merge(assertCurrent);
        assertCurrent();

        const { effectiveSource } = deps.playback.resolveMerge(prepared);

        // Phase 1 (Prepare barrier): the host and every guest fetch missing
        // assets, compile, build Rust DSP modules and run `prepare_resources`
        // on the exact `effectiveSource` BEFORE the host stamps
        // `originHostMs` / `atBar` and broadcasts the Phase 2 commit.
        if (deps.peerRegistry.guests.size > 0) {
            const outcome = await this.prepare.prepare(
                bufferPath,
                effectiveSource,
                accessedAssets,
                isCurrent,
                assertCurrent,
            );
            if (outcome === 'cancelled') {
                return CANCELLED;
            }
        }
        await this.awaitResetSwitch(bufferPath, trigger, assertCurrent);
        assertCurrent();

        deps.slotClaims.noteOwnersBeforeRun();
        const command = deps.playback.finalizeRun(
            bufferPath,
            trigger,
            senderId,
            prepared,
            isRequeue,
        );
        deps.controlQueue.clearBuffer(bufferPath);
        deps.slotClaims.settleCommittedRun(bufferPath);
        return command;
    }

    /** Merges the text of `normalized` as `senderId` may play it. */
    private async mergeText(
        normalized: string,
        trigger: QueuedTrigger,
        senderId: string,
        assertCurrent: () => void,
    ): Promise<MergedRun> {
        const { deps } = this;
        const existingSource = deps.docs.getContent(normalized);
        let source: string;
        if (existingSource === null) {
            const loaded = await deps.files.loadFile(normalized);
            assertCurrent();
            source = deps.docs.getContent(normalized) ?? loaded.content;
        } else {
            source = existingSource;
        }

        // The run plays the text as it is here; what is typed while it
        // validates and the guests prepare waits for the next run.
        const liveTree = deps.slotClaims.treeOf(normalized, source);
        const playingThisBuffer = deps.playback.isPlayingBuffer(normalized);
        const own = playingThisBuffer
            ? ownBuffer(source, liveTree, () =>
                  deps.docs.viewOf(normalized, senderId),
              )
            : { source, tree: liveTree };

        const prepared = deps.playback.prepareRun(
            normalized,
            own.source,
            playingThisBuffer
                ? deps.slotClaims.editsOfOthers(normalized, senderId)
                : undefined,
            own.tree,
        );
        const { accessedAssets } = await deps.playback.validatePrepared(
            normalized,
            prepared,
            source,
        );
        return {
            accessedAssets,
            bufferPath: normalized,
            prepared,
            senderId,
            trigger,
        };
    }

    /** Merges the owed runs onto what plays. */
    private async mergeOwed(request: RunRequest): Promise<MergedRun> {
        const { playback } = this.deps;
        const owed = playback.getOwed();
        if (!owed) {
            throw new SupersededRun();
        }
        const { bufferPath, senderIds, trigger } = owed;
        request.bufferPath = bufferPath;
        const prepared = playback.prepareOwed();
        const { accessedAssets } = await playback.validatePrepared(
            bufferPath,
            prepared,
            prepared.runSource,
        );
        return {
            accessedAssets,
            bufferPath,
            prepared,
            senderId: senderIds.at(-1)!,
            trigger,
        };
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
