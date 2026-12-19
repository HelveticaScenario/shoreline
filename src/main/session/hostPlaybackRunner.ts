import type { QueuedTrigger } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type { AuditionMark } from '../../shared/auditionTypes';
import type { SessionPlaybackRunResult } from '../../shared/sessionTypes';
import type { TempoMeta } from '../../shared/sessionAst';
import { reportRunActivity } from '../runActivity';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import { HostRunPrepare, type HostRunPrepareDeps } from './hostRunPrepare';
import { RunQueue } from './hostRunQueue';
import {
    auditionRefusal,
    resolveRunSource,
    type HostRunPlay,
} from './hostRunSource';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostPlaybackRunnerDeps extends HostRunPrepareDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
    /** The name session peer `peerId` goes by, which an audition credits. */
    peerName: (peerId: string) => string | undefined;
}

const MAX_RUN_PASSES = 3;

const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** The slots whose committed text differs between `before` and `after`. */
function changedSlotIds(
    before: ReadonlyMap<string, string> | null,
    after: ReadonlyMap<string, string> | null,
): string[] {
    const ids = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])]);
    return [...ids].filter((id) => before?.get(id) !== after?.get(id));
}

/** Unwinds a run that its sender's newer run, a stop or the session's end superseded. */
class SupersededRun extends Error {
    constructor() {
        super('Playback run superseded');
    }
}

/**
 * Runs a buffer for every peer: scopes the run by slot claims, validates it,
 * holds a prepare barrier until every guest has the assets and a staged
 * patch, then commits. A run may play a history node or the buffer's
 * baseline in place of its text. Runs go one at a time in request order; a
 * newer run from the same sender, a stop or the session's end supersedes a
 * run.
 */
export class HostPlaybackRunner {
    private readonly queue = new RunQueue();
    private readonly prepare: HostRunPrepare;
    /** Ends the running run's wait for a reset switch to land, if it waits. */
    private wakeResetWait: (() => void) | null = null;

    constructor(private readonly deps: HostPlaybackRunnerDeps) {
        this.prepare = new HostRunPrepare(deps);
    }

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.prepare.clearUnindexed();
    }

    /** Supersedes every run, waiting or running, and discards the staged patch. */
    cancelPending(): void {
        this.queue.supersedeAll();
        this.deps.playback.forgetPrepared();
        this.abortHostPrepare();
    }

    /**
     * Ends the running run's waits on its host prepare and on a reset switch
     * landing, so a run that was superseded unwinds at once.
     */
    abortHostPrepare(): void {
        this.wakeResetWait?.();
        this.prepare.abortHostPrepare();
    }

    /**
     * Cancels the runs of buffers at or under `normalized`, which is being
     * renamed or deleted.
     */
    cancelRunOn(normalized: string): void {
        if (this.queue.supersedeUnder(normalized)) {
            this.unblockRunning();
        }
    }

    cancelAssetSync(): boolean {
        if (!this.deps.assetBarrier.isActive() && !this.prepare.isPreparing()) {
            return false;
        }
        this.cancelPending();
        return this.deps.assetBarrier.cancel();
    }

    /**
     * Settles to the committed command, or to `cancelled` once the run is
     * superseded or its asset sync is cancelled; a superseded run reports no
     * error whatever it threw. Rejects only for a real failure.
     */
    async run(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta: TempoMeta | undefined,
        senderId: string,
        play?: HostRunPlay,
    ): Promise<SessionPlaybackRunResult> {
        // Back returns to the buffer whose baseline the auditions held,
        // whichever buffer's node sounds.
        const normalized =
            (play?.kind === 'return'
                ? this.deps.playback.getActiveBufferPath()
                : null) ?? normalizeRelativePath(bufferPath);
        const { run, supersededRunning } = this.queue.enqueue(
            senderId,
            normalized,
        );
        if (supersededRunning) {
            this.unblockRunning();
        }
        const isCurrent = () => !this.deps.isDisposed() && !run.superseded;
        let started = false;
        try {
            await run.turn;
            if (!isCurrent()) {
                return CANCELLED;
            }
            started = true;
            return await this.runPasses(
                normalized,
                trigger,
                tempoMeta,
                senderId,
                play,
                isCurrent,
            );
        } catch (err) {
            if (!isCurrent()) {
                return CANCELLED;
            }
            throw err;
        } finally {
            if (started) {
                this.deps.playback.forgetPrepared();
            }
            this.queue.finish(run);
        }
    }

    /**
     * Ends the wait of a superseded running run on its host prepare and the
     * guests, so the runs queued behind it start.
     */
    private unblockRunning(): void {
        this.abortHostPrepare();
        if (this.deps.assetBarrier.isActive()) {
            this.deps.assetBarrier.cancel();
        }
    }

    private async runPasses(
        normalized: string,
        trigger: QueuedTrigger,
        tempoMeta: TempoMeta | undefined,
        senderId: string,
        play: HostRunPlay | undefined,
        isCurrent: () => boolean,
    ): Promise<SessionPlaybackRunResult> {
        const { deps } = this;
        const assertCurrent = () => {
            if (!isCurrent()) {
                throw new SupersededRun();
            }
        };
        await deps.controlQueue.drain();
        assertCurrent();
        const resolved = await resolveRunSource(deps, normalized, play);
        assertCurrent();
        const { cue, fixed } = resolved;
        let { source } = resolved;
        const audition: AuditionMark | undefined = resolved.audition && {
            ...resolved.audition,
            by: deps.peerName(senderId),
        };

        const syncedShas = new Set<string>();

        for (let pass = 1; ; pass++) {
            const liveTree = buildPatchDocumentTree(
                parseShoreline(source, {
                    cache: false,
                    recover: true,
                }),
            );
            const playingThisBuffer = deps.playback.isPlayingBuffer(normalized);
            // Claims scope edits to the buffer's text, which a fixed source
            // is not; a song's run changes only the song's slots.
            const { targetSlotIds, excludedClaimIds } = cue
                ? { targetSlotIds: [...cue.slotIds] }
                : fixed
                  ? {}
                  : deps.slotClaims.scopeRun(
                        normalized,
                        source,
                        liveTree,
                        playingThisBuffer,
                        senderId,
                    );

            const prepared = deps.playback.prepareRun(
                normalized,
                source,
                targetSlotIds,
                excludedClaimIds,
                liveTree,
                audition,
            );
            if (cue) {
                prepared.cue = { atBar: cue.atBar, mark: cue.mark };
            }
            const { accessedAssets, runtimeErrors } =
                await deps.playback.validatePrepared(normalized, prepared);
            assertCurrent();

            const { effectiveSource, plan } = deps.playback.resolveMerge(
                prepared,
                runtimeErrors,
            );
            if (audition && !plan.isComplete) {
                throw new Error(auditionRefusal(plan));
            }

            // Phase 1 (Prepare barrier): sync any uncached assets AND have both
            // Host and every Guest compile, decode, build Rust DSP modules and
            // run `prepare_resources` on the exact `effectiveSource` BEFORE the
            // Host stamps `originHostMs` / `atBar` and broadcasts Phase 2 commit.
            if (deps.peerRegistry.guests.size > 0) {
                const outcome = await this.prepare.prepareGuests(
                    normalized,
                    effectiveSource,
                    accessedAssets,
                    syncedShas,
                    isCurrent,
                    assertCurrent,
                );
                if (outcome === 'cancelled') {
                    return CANCELLED;
                }
                if (outcome === 'synced' && !fixed) {
                    const latestSource =
                        deps.docs.getContent(normalized) ?? source;
                    if (latestSource !== source && pass < MAX_RUN_PASSES) {
                        deps.bridge.discardPreparedSessionPatch?.();
                        source = latestSource;
                        continue;
                    }
                }
            } else if (deps.assetBarrier.isActive()) {
                deps.assetBarrier.cancel();
            }
            await this.awaitResetSwitch(normalized, trigger, assertCurrent);
            assertCurrent();

            const before = deps.playback.getCommittedSlotSources(normalized);
            const command = deps.playback.finalizeRun(
                normalized,
                trigger,
                senderId,
                tempoMeta,
                targetSlotIds,
                prepared,
                runtimeErrors,
            );
            if (!fixed) {
                deps.controlQueue.clearBuffer(normalized);
                deps.slotClaims.settleCommittedRun(
                    normalized,
                    playingThisBuffer,
                    senderId,
                    deps.playback.getLastCommittedSlotIds(),
                    changedSlotIds(
                        before,
                        deps.playback.getCommittedSlotSources(normalized),
                    ),
                );
            } else if (deps.slotClaims.syncCommitted(normalized)) {
                // The sender's claims stay: a fixed source holds none of their edits.
                deps.slotClaims.broadcastClaims();
            }
            return command;
        }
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
            await new Promise<void>((resolve) => {
                const wake = () => {
                    clearTimeout(timer);
                    if (this.wakeResetWait === wake) {
                        this.wakeResetWait = null;
                    }
                    resolve();
                };
                const timer = setTimeout(
                    wake,
                    Math.max(1, landingMs - Date.now() + 1),
                );
                this.wakeResetWait = wake;
            });
            assertCurrent();
        }
    }
}
