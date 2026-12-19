import type { QueuedTrigger } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type {
    AssetManifestEntry,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import type { TempoMeta } from '../../shared/sessionAst';
import {
    cleanAssetLiteral,
    findReferencedManifestEntries,
    indexManifest,
    lookupManifestEntry,
} from './assetHelpers';
import { reportRunActivity } from '../runActivity';
import type { AssetBarrierResult, HostAssetBarrier } from './hostAssetBarrier';
import type { HostAssetStore } from './hostAssetStore';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostFileStore } from './hostFileStore';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import { RunQueue } from './hostRunQueue';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostPlaybackRunnerDeps {
    bridge: SessionHostBridge;
    docs: WorkspaceDocStore;
    files: HostFileStore;
    playback: HostPlaybackController;
    assetStore: HostAssetStore;
    assetBarrier: HostAssetBarrier;
    peerRegistry: HostPeerRegistry;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
}

const MAX_RUN_PASSES = 3;

const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** Unwinds a run that its sender's newer run, a stop or the session's end superseded. */
class SupersededRun extends Error {
    constructor() {
        super('Playback run superseded');
    }
}

function matchManifestEntries(
    source: string,
    accessedAssets: readonly string[],
    manifest: readonly AssetManifestEntry[],
): { entries: AssetManifestEntry[]; unindexed: string[] } {
    const index = indexManifest(manifest);
    const matched = new Map<string, AssetManifestEntry>();
    const unindexed: string[] = [];
    for (const raw of accessedAssets) {
        const cleaned = cleanAssetLiteral(raw);
        if (!cleaned || cleaned.startsWith('builtin/')) {
            continue;
        }
        const exact = lookupManifestEntry(index, cleaned);
        if (exact) {
            matched.set(exact.path, exact);
        } else {
            unindexed.push(cleaned);
        }
    }
    for (const entry of findReferencedManifestEntries(source, index)) {
        matched.set(entry.path, entry);
    }
    return { entries: [...matched.values()], unindexed };
}

/**
 * Runs a buffer for every peer: scopes the run by slot claims, validates it,
 * holds a prepare barrier until every guest has the assets and a staged
 * patch, then commits. Runs go one at a time in request order; a newer run
 * from the same sender, a stop or the session's end supersedes a run.
 */
export class HostPlaybackRunner {
    private readonly queue = new RunQueue();
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();
    private activeHostPrepareAc: AbortController | null = null;
    /** Ends the running run's wait for a reset switch to land, if it waits. */
    private wakeResetWait: (() => void) | null = null;

    constructor(private readonly deps: HostPlaybackRunnerDeps) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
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
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch?.();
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
        if (!this.deps.assetBarrier.isActive() && !this.activeHostPrepareAc) {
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
    ): Promise<SessionPlaybackRunResult> {
        const normalized = normalizeRelativePath(bufferPath);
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
        const existingSource = deps.docs.getContent(normalized);
        let source: string;
        if (existingSource === null) {
            const loaded = await deps.files.loadFile(normalized);
            assertCurrent();
            source = deps.docs.getContent(normalized) ?? loaded.content;
        } else {
            source = existingSource;
        }

        const syncedShas = new Set<string>();

        for (let pass = 1; ; pass++) {
            const liveTree = buildPatchDocumentTree(
                parseShoreline(source, {
                    cache: false,
                    recover: true,
                }),
            );
            const playingThisBuffer = deps.playback.isPlayingBuffer(normalized);
            const { targetSlotIds, excludedClaimIds } =
                deps.slotClaims.scopeRun(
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
            );
            const { accessedAssets, runtimeErrors } =
                await deps.playback.validatePrepared(normalized, prepared);
            assertCurrent();

            const { effectiveSource } = deps.playback.resolveMerge(
                prepared,
                runtimeErrors,
            );

            // Phase 1 (Prepare barrier): sync any uncached assets AND have both
            // Host and every Guest compile, decode, build Rust DSP modules and
            // run `prepare_resources` on the exact `effectiveSource` BEFORE the
            // Host stamps `originHostMs` / `atBar` and broadcasts Phase 2 commit.
            if (deps.peerRegistry.guests.size > 0) {
                const outcome = await this.prepareGuests(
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
                if (outcome === 'synced') {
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

            const command = deps.playback.finalizeRun(
                normalized,
                trigger,
                senderId,
                tempoMeta,
                targetSlotIds,
                prepared,
                runtimeErrors,
            );
            deps.controlQueue.clearBuffer(normalized);
            deps.slotClaims.settleCommittedRun(
                normalized,
                playingThisBuffer,
                senderId,
                deps.playback.getLastCommittedSlotIds(),
            );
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

    /**
     * Holds the prepare barrier for one pass: matches the run's assets to the
     * manifest (relisting the workspace once for unindexed ones), then waits
     * for every guest's asset sync and staged patch alongside the host's own.
     * Returns `'synced'` when assets were transferred, so the caller re-reads
     * the buffer, which may have changed during the transfer, and
     * `'cancelled'` when the barrier was cancelled without a failure.
     */
    private async prepareGuests(
        normalized: string,
        effectiveSource: string,
        accessedAssets: readonly string[],
        syncedShas: Set<string>,
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<'ready' | 'synced' | 'cancelled'> {
        const { deps } = this;
        let manifest = await deps.assetStore.waitReady();
        assertCurrent();
        let matched = matchManifestEntries(
            effectiveSource,
            accessedAssets,
            manifest,
        );
        if (matched.unindexed.some((p) => !this.unindexedAfterRefresh.has(p))) {
            await deps.files.refreshWorkspace();
            assertCurrent();
            manifest = await deps.assetStore.waitReady();
            assertCurrent();
            matched = matchManifestEntries(
                effectiveSource,
                accessedAssets,
                manifest,
            );
            for (const p of matched.unindexed) {
                this.unindexedAfterRefresh.add(p);
            }
        }
        const needed = matched.entries.filter(
            (e) => !syncedShas.has(e.sha256.toLowerCase()),
        );
        if (deps.peerRegistry.guests.size === 0) {
            if (deps.assetBarrier.isActive()) {
                deps.assetBarrier.cancel();
            }
            return 'ready';
        }
        const hostPrepareAc = new AbortController();
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = hostPrepareAc;
        const barrierPromise = deps.assetBarrier.prepare(
            normalized,
            needed,
            deps.peerRegistry.guests,
            effectiveSource,
        );
        const hostPreparePromise = deps.bridge.prepareSessionPatch
            ? deps.bridge.prepareSessionPatch(
                  normalized,
                  effectiveSource,
                  hostPrepareAc.signal,
              )
            : Promise.resolve();
        // Once the host's own patch is staged, what is left is the guests'.
        void hostPreparePromise.then(
            () => {
                if (isCurrent() && deps.assetBarrier.isActive()) {
                    reportRunActivity({ kind: 'waitingForPeers' });
                }
            },
            () => {},
        );
        let syncResult: AssetBarrierResult;
        try {
            const [res] = await Promise.all([
                barrierPromise,
                hostPreparePromise.catch((err) => {
                    if (isCurrent()) {
                        deps.assetBarrier.cancel();
                    }
                    throw err;
                }),
            ]);
            syncResult = res;
        } catch (err) {
            hostPrepareAc.abort();
            deps.bridge.discardPreparedSessionPatch?.();
            throw err;
        } finally {
            if (this.activeHostPrepareAc === hostPrepareAc) {
                this.activeHostPrepareAc = null;
            }
        }
        if (syncResult.stalledPeers) {
            console.warn(
                '[session] starting without unresponsive guests:',
                syncResult.stalledPeers.join(', '),
            );
        }
        if (syncResult.unpreparedPeers) {
            console.warn(
                '[session] starting without guests that could not prepare the patch:',
                syncResult.unpreparedPeers.join(', '),
            );
        }
        if (!syncResult.ready) {
            deps.bridge.discardPreparedSessionPatch?.();
            if (syncResult.error === undefined) {
                return 'cancelled';
            }
            throw new Error(syncResult.error);
        }
        assertCurrent();
        for (const entry of needed) {
            syncedShas.add(entry.sha256.toLowerCase());
        }
        return needed.length > 0 ? 'synced' : 'ready';
    }
}
