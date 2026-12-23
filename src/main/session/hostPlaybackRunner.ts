import type { QueuedTrigger } from '@modular/core';
import type {
    AssetManifestEntry,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import {
    cleanAssetLiteral,
    findReferencedManifestEntries,
    indexManifest,
    lookupManifestEntry,
} from './assetHelpers';
import { reportRunActivity } from '../runActivity';
import type { HostAssetBarrier } from './hostAssetBarrier';
import type { HostAssetStore } from './hostAssetStore';
import type { HostControlCommitQueue } from './hostControlQueue';
import type { HostFileStore } from './hostFileStore';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { ownBuffer } from './ownBuffer';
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
    peerRegistry: HostPeerRegistry;
    controlQueue: HostControlCommitQueue;
    slotClaims: HostSlotClaims;
    isDisposed: () => boolean;
}

const CANCELLED: SessionPlaybackRunResult = { kind: 'cancelled' };

/** Unwinds a run that a newer run, a stop or the session's end superseded. */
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
 * patch, then commits. A newer run or a stop supersedes a run in flight.
 */
export class HostPlaybackRunner {
    private playbackRequestGen = 0;
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();
    private activeHostPrepareAc: AbortController | null = null;
    /** The buffer the run in flight plays, while one is. */
    private runningPath: string | null = null;

    constructor(private readonly deps: HostPlaybackRunnerDeps) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
    }

    /** Supersedes any run in flight and discards its staged patch. */
    cancelPending(): void {
        this.playbackRequestGen += 1;
        this.runningPath = null;
        this.deps.playback.forgetPrepared();
        this.abortHostPrepare();
    }

    abortHostPrepare(): void {
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    /**
     * Cancels the run in flight when its buffer is at or under `normalized`,
     * which is being renamed or deleted.
     */
    cancelRunOn(normalized: string): void {
        if (
            this.runningPath === null ||
            !matchesOrUnder(this.runningPath, normalized)
        ) {
            return;
        }
        this.cancelPending();
        if (this.deps.assetBarrier.isActive()) {
            this.deps.assetBarrier.cancel();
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
        senderId: string,
    ): Promise<SessionPlaybackRunResult> {
        const gen = ++this.playbackRequestGen;
        const isCurrent = () =>
            !this.deps.isDisposed() && gen === this.playbackRequestGen;
        this.runningPath = null;
        try {
            const normalized = normalizeRelativePath(bufferPath);
            this.runningPath = normalized;
            const running = this.runCurrent(
                normalized,
                trigger,
                senderId,
                isCurrent,
            );
            this.deps.bridge.onRunStarting?.(normalized, running);
            return await running;
        } catch (err) {
            if (!isCurrent()) {
                return CANCELLED;
            }
            throw err;
        } finally {
            if (gen === this.playbackRequestGen) {
                this.runningPath = null;
                this.deps.playback.forgetPrepared();
            }
        }
    }

    private async runCurrent(
        normalized: string,
        trigger: QueuedTrigger,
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
        assertCurrent();

        const { effectiveSource } = deps.playback.resolveMerge(prepared);

        // Phase 1 (Prepare barrier): the host and every guest fetch missing
        // assets, compile, build Rust DSP modules and run `prepare_resources`
        // on the exact `effectiveSource` BEFORE the host stamps
        // `originHostMs` / `atBar` and broadcasts the Phase 2 commit.
        if (deps.peerRegistry.guests.size > 0) {
            const outcome = await this.prepareGuests(
                normalized,
                effectiveSource,
                accessedAssets,
                isCurrent,
                assertCurrent,
            );
            if (outcome === 'cancelled') {
                return CANCELLED;
            }
        }
        await this.awaitResetSwitch(normalized, trigger, assertCurrent);

        const command = deps.playback.finalizeRun(
            normalized,
            trigger,
            senderId,
            prepared,
        );
        deps.controlQueue.clearBuffer(normalized);
        deps.slotClaims.settleCommittedRun(normalized);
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

    /**
     * Holds the prepare barrier: matches the run's assets to the manifest
     * (relisting the workspace once for unindexed ones), then waits for every
     * guest's asset sync and staged patch alongside the host's own. Returns
     * `'cancelled'` when the barrier was cancelled without a failure.
     */
    private async prepareGuests(
        normalized: string,
        effectiveSource: string,
        accessedAssets: readonly string[],
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<'ready' | 'cancelled'> {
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
        const hostPrepareAc = new AbortController();
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = hostPrepareAc;
        const barrierPromise = deps.assetBarrier.prepare(
            normalized,
            matched.entries,
            deps.peerRegistry.guests,
            effectiveSource,
        );
        const hostPreparePromise = deps.bridge.prepareSessionPatch(
            normalized,
            effectiveSource,
            matched.entries,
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
