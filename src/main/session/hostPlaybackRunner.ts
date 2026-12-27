import type { QueuedTrigger } from '@modular/core';
import type {
    AssetManifestEntry,
    SessionNeededEdit,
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

/** An update a performer asked for that has not settled. */
class RunRequest {
    path: string | null = null;
    /** The text it is of and the run that comes of it, once that is read. */
    asked: Pick<AskedRun, 'moment' | 'run'> | null = null;
    isCancelled = false;
    /** What to tell its performer, if they did not cancel it themselves. */
    private cancelReason: string | null = null;
    private settle!: () => void;
    /** Resolves once the request no longer holds up those after it. */
    readonly settled = new Promise<void>((resolve) => {
        this.settle = resolve;
    });

    constructor(readonly senderId: string) {}

    finish(): void {
        this.settle();
    }

    cancel(reason: string | null = null): void {
        this.isCancelled = true;
        this.cancelReason = reason;
        this.finish();
    }

    /** What it settles to once cancelled, or the error that says why. */
    cancelled(cause?: unknown): SessionPlaybackRunResult {
        if (this.cancelReason !== null) {
            throw new Error(this.cancelReason, { cause });
        }
        return CANCELLED;
    }
}

/**
 * Runs a buffer for every peer: composes what the performer's update plays,
 * validates it, holds a prepare barrier until every guest has the assets and
 * a staged patch, then commits. Performers' updates land one after another in
 * the order they asked; a newer one by the same performer, or a stop,
 * supersedes theirs.
 */
export class HostPlaybackRunner {
    /** In the order asked for; the first is the one in flight. */
    private requests: RunRequest[] = [];
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();
    private activeHostPrepareAc: AbortController | null = null;

    constructor(private readonly deps: HostPlaybackRunnerDeps) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
    }

    /** Supersedes every run and discards the staged patch. */
    cancelPending(): void {
        this.cancel(() => true);
        this.abortHostPrepare();
    }

    abortHostPrepare(): void {
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    /**
     * Cancels the runs whose buffer is at or under `normalized`, which is
     * being renamed or deleted, and tells their performers.
     */
    cancelRunOn(normalized: string): void {
        const active = this.requests.at(0);
        this.cancel(
            ({ path }) => path !== null && matchesOrUnder(path, normalized),
            'The file was moved, renamed or deleted before your update could play. Update again.',
        );
        if (active?.isCancelled) {
            this.dropActive();
        }
    }

    cancelAssetSync(): boolean {
        if (!this.isPreparing) {
            return false;
        }
        const active = this.requests.at(0);
        this.cancel((request) => request === active);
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

    private cancel(
        isMeant: (request: RunRequest) => boolean,
        reason?: string,
    ): void {
        const meant = this.requests.filter(isMeant);
        this.requests = this.requests.filter((each) => !meant.includes(each));
        meant.forEach((request) => request.cancel(reason));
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
        const request = new RunRequest(senderId);
        this.cancel((each) => each.senderId === senderId);
        const earlier = [...this.requests];
        this.requests.push(request);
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
            await Promise.all(earlier.map(({ settled }) => settled));
            assertCurrent();
            const running = this.runCurrent(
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
                if (this.requests.at(0) === request) {
                    this.dropActive();
                }
                this.requests = this.requests.filter((r) => r !== request);
                request.finish();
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

    private async runCurrent(
        asked: AskedRun,
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<SessionPlaybackRunResult> {
        const { deps } = this;
        const { normalized, run, senderId, source, trigger } = asked;
        const update = composeAsked(asked);
        if (update.kind !== 'plays') {
            return update;
        }
        run.plays(update.source);
        const accessedAssets = await deps.playback.validateRun(run, source);
        assertCurrent();

        // Phase 1 (Prepare barrier): the host and every guest fetch missing
        // assets, compile, build Rust DSP modules and run `prepare_resources`
        // on what the run plays BEFORE the host stamps `originHostMs` / `atBar`
        // and broadcasts the Phase 2 commit.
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
        await this.awaitResetSwitch(normalized, trigger, assertCurrent);

        const command = deps.playback.finalizeRun(run, trigger, senderId);
        deps.controlQueue.clearBuffer(normalized);
        deps.slotClaims.settleCommittedRun(asked);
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
        source: string,
        accessedAssets: readonly string[],
        isCurrent: () => boolean,
        assertCurrent: () => void,
    ): Promise<'ready' | 'cancelled'> {
        const { deps } = this;
        let manifest = await deps.assetStore.waitReady();
        assertCurrent();
        let matched = matchManifestEntries(source, accessedAssets, manifest);
        if (matched.unindexed.some((p) => !this.unindexedAfterRefresh.has(p))) {
            await deps.files.refreshWorkspace();
            assertCurrent();
            manifest = await deps.assetStore.waitReady();
            assertCurrent();
            matched = matchManifestEntries(source, accessedAssets, manifest);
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
            source,
        );
        const hostPreparePromise = deps.bridge.prepareSessionPatch(
            normalized,
            source,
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
