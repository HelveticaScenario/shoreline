import type { QueuedTrigger } from '@modular/core';
import type {
    SessionCancelRunResult,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import { reportRunActivity } from '../runActivity';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostPlaybackController } from './hostPlayback';
import { HostRunPrepare, type HostRunPrepareDeps } from './hostRunPrepare';
import type { PreparedRun } from './hostRunScope';
import type { HostSlotClaims } from './hostSlotClaims';
import type { ParsedText } from './hostSlotTree';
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

/** One performer's press of Update. */
interface Update {
    readonly bufferPath: string;
    readonly senderId: string;
    readonly trigger: QueuedTrigger;
}

/** An update and the text it was pressed on. */
interface PressedText {
    readonly update: Update;
    readonly source: string;
    /** `source` as the update's sender may play it. */
    readonly own: ParsedText;
    /** The playback's `controlMark` as it was read. */
    readonly mark: number;
}

/** What is being prepared: the owed runs, while there are any, then `update`. */
interface RunRequest {
    /** Null when only owed runs, which may be several people's, wait. */
    readonly update: Update | null;
    /** Counts the times it started over on a changed baseline. */
    attempt: number;
}

/** One pass over a request, over once something changes under it. */
interface Attempt {
    readonly isCurrent: () => boolean;
    /** Throws once the attempt is over. */
    readonly assertCurrent: () => void;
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
        this.deps.playback.forgetControls();
        this.prepare.cancel();
    }

    /** Has the run in flight start over, as what it merges onto has changed. */
    private startOver(): void {
        if (this.request) {
            this.request.attempt += 1;
            this.prepare.cancel();
        }
    }

    /**
     * Cancels the update in flight when its buffer is at or under
     * `normalized`, which is being renamed or deleted. Owed runs of such a
     * buffer start over once it is.
     */
    cancelRunOn(normalized: string): void {
        const isUnder = (path: string | undefined) =>
            path !== undefined && matchesOrUnder(path, normalized);
        if (isUnder(this.request?.update?.bufferPath)) {
            this.cancelPending();
            this.queueOwed();
        } else if (isUnder(this.deps.playback.getOwed()?.bufferPath)) {
            this.startOver();
        }
    }

    /**
     * Cancels `senderId`'s updates, whether one is still being prepared or
     * waits for its bar. Everyone else's stay: a queued update that held
     * theirs too is queued again without `senderId`'s, and a run in flight
     * starts over without them.
     */
    cancelQueued(senderId: string): SessionCancelRunResult {
        const { onRunDropped, playback, slotClaims } = this.deps;
        const inFlight = this.request?.update;
        const isCancelled =
            inFlight?.senderId === senderId && inFlight.trigger !== 'Immediate';
        if (isCancelled) {
            this.cancelPending();
        }
        const { changed, outcome, stranded } = playback.cancelQueued(senderId);
        if (changed) {
            this.cancelledBy = senderId;
            slotClaims.settleCancelledRun();
            this.startOver();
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

    /**
     * Queues the runs a cancelled update held for others again, unless a run
     * in flight does so first.
     */
    private queueOwed(): void {
        const { isDisposed, playback } = this.deps;
        if (!this.request && playback.getOwed() && !isDisposed()) {
            void this.runRequest(null);
        }
    }

    /** Gives up on the owed runs, and tells whoever else made them. */
    private dropOwed(cancelledBy: string): void {
        const { onRunDropped, playback } = this.deps;
        const owed = playback.getOwed();
        playback.forgetOwed();
        for (const senderId of owed?.senderIds ?? []) {
            if (senderId !== cancelledBy) {
                onRunDropped({ cancelledBy, isPartial: false, senderId });
            }
        }
    }

    /** Cancels the update being prepared for everyone. */
    cancelAssetSync(cancelledBy: string): boolean {
        if (!this.prepare.isActive()) {
            return false;
        }
        const isUpdate = Boolean(this.request?.update);
        this.cancelPending();
        if (isUpdate) {
            this.queueOwed();
        } else {
            this.dropOwed(cancelledBy);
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
        return this.runRequest({ bufferPath, senderId, trigger });
    }

    /**
     * Queues the owed runs again, then runs `update`. Each time the baseline
     * changes under them it starts over, with the text `update` was pressed on.
     */
    private async runRequest(
        update: Update | null,
    ): Promise<SessionPlaybackRunResult> {
        const { controlQueue, isDisposed, playback } = this.deps;
        const request: RunRequest = { attempt: 0, update };
        this.request = request;
        const isLatest = () => !isDisposed() && this.request === request;
        let text: PressedText | null = null;
        try {
            while (isLatest()) {
                const started = request.attempt;
                const isCurrent = () =>
                    isLatest() && request.attempt === started;
                const assertCurrent = () => {
                    if (!isCurrent()) {
                        throw new SupersededRun();
                    }
                };
                const attempt: Attempt = { assertCurrent, isCurrent };
                try {
                    await controlQueue.drain();
                    assertCurrent();
                    if (update) {
                        text ??= await this.readText(update, assertCurrent);
                    }
                    await this.commitOwed(attempt);
                    return text
                        ? await this.commitText(text, attempt)
                        : CANCELLED;
                } catch (err) {
                    if (isCurrent()) {
                        if (err instanceof SupersededRun) {
                            return CANCELLED;
                        }
                        throw err;
                    }
                }
            }
            return CANCELLED;
        } finally {
            if (this.request === request) {
                this.request = null;
                playback.forgetControls();
                this.queueOwed();
            }
        }
    }

    /** Reads the text `update` plays. What is typed after waits for the next. */
    private async readText(
        update: Update,
        assertCurrent: () => void,
    ): Promise<PressedText> {
        const { docs, files, playback, slotClaims } = this.deps;
        const { bufferPath, senderId } = update;
        let source = docs.getContent(bufferPath);
        if (source === null) {
            const loaded = await files.loadFile(bufferPath);
            assertCurrent();
            source = docs.getContent(bufferPath) ?? loaded.content;
        }
        const tree = slotClaims.treeOf(bufferPath, source);
        return {
            mark: playback.controlMark(),
            own: playback.isPlayingBuffer(bufferPath)
                ? ownBuffer(source, tree, () =>
                      docs.viewOf(bufferPath, senderId),
                  )
                : { source, tree },
            source,
            update,
        };
    }

    /** Queues the owed runs again, or drops them when they cannot play. */
    private async commitOwed(attempt: Attempt): Promise<void> {
        const { playback } = this.deps;
        const owed = playback.getOwed();
        if (!owed) {
            return;
        }
        const { bufferPath, senderIds, trigger } = owed;
        try {
            const prepared = playback.prepareOwed();
            await this.commit(
                { bufferPath, senderId: senderIds.at(-1)!, trigger },
                prepared,
                prepared.runSource,
                true,
                attempt,
            );
        } catch (err) {
            attempt.assertCurrent();
            console.warn('[session] an update could not wait:', err);
            this.dropOwed(this.cancelledBy);
        }
    }

    /** Commits what the sender may play of a pressed text onto what plays. */
    private commitText(
        { mark, own, source, update }: PressedText,
        attempt: Attempt,
    ): Promise<SessionPlaybackCommand> {
        const { playback, slotClaims } = this.deps;
        const { bufferPath, senderId } = update;
        const text = playback.withControlsSince(mark, bufferPath, own);
        const prepared = playback.prepareRun(
            bufferPath,
            text.source,
            playback.isPlayingBuffer(bufferPath)
                ? slotClaims.editsOfOthers(bufferPath, senderId)
                : undefined,
            text.tree,
        );
        return this.commit(update, prepared, source, false, attempt);
    }

    /**
     * Validates a merge, has every peer prepare it, and commits it. Its errors
     * name lines of `editorSource`. `isRequeue` marks the owed runs' merge.
     */
    private async commit(
        { bufferPath, senderId, trigger }: Update,
        prepared: PreparedRun,
        editorSource: string,
        isRequeue: boolean,
        { assertCurrent, isCurrent }: Attempt,
    ): Promise<SessionPlaybackCommand> {
        const { controlQueue, peerRegistry, playback, slotClaims } = this.deps;
        const { accessedAssets } = await playback.validatePrepared(
            bufferPath,
            prepared,
            editorSource,
        );
        assertCurrent();

        // Phase 1 (Prepare barrier): the host and every guest fetch missing
        // assets, compile, build Rust DSP modules and run `prepare_resources`
        // on the exact `effectiveSource` BEFORE the host stamps
        // `originHostMs` / `atBar` and broadcasts the Phase 2 commit.
        if (peerRegistry.guests.size > 0) {
            const outcome = await this.prepare.prepare(
                bufferPath,
                playback.resolveMerge(prepared).effectiveSource,
                accessedAssets,
                isCurrent,
                assertCurrent,
            );
            if (outcome === 'cancelled') {
                throw new SupersededRun();
            }
        }
        await this.awaitResetSwitch(bufferPath, trigger, assertCurrent);
        assertCurrent();

        slotClaims.noteOwnersBeforeRun();
        const command = playback.finalizeRun(
            bufferPath,
            trigger,
            senderId,
            prepared,
            isRequeue,
        );
        controlQueue.clearBuffer(bufferPath);
        slotClaims.settleCommittedRun(bufferPath);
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
