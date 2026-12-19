import type { AssetManifestEntry } from '../../shared/sessionTypes';
import {
    cleanAssetLiteral,
    findReferencedManifestEntries,
    indexManifest,
    lookupManifestEntry,
} from './assetHelpers';
import { reportRunActivity } from '../runActivity';
import type { AssetBarrierResult, HostAssetBarrier } from './hostAssetBarrier';
import type { HostAssetStore } from './hostAssetStore';
import type { HostFileStore } from './hostFileStore';
import type { HostPeerRegistry } from './hostPeers';
import type { SessionHostBridge } from './sessionTypesInternal';

/** What the prepare barrier reads: the assets, the guests and the host's own staging. */
export interface HostRunPrepareDeps {
    assetBarrier: HostAssetBarrier;
    assetStore: HostAssetStore;
    bridge: SessionHostBridge;
    files: HostFileStore;
    peerRegistry: HostPeerRegistry;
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
 * The prepare barrier of a session run: every guest syncs the run's assets
 * and stages its patch alongside the host's own before the run commits.
 */
export class HostRunPrepare {
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();
    private activeHostPrepareAc: AbortController | null = null;

    constructor(private readonly deps: HostRunPrepareDeps) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
    }

    /** Whether the host is staging a run's patch. */
    isPreparing(): boolean {
        return this.activeHostPrepareAc !== null;
    }

    /** Ends the host's own prepare and discards the patch it staged. */
    abortHostPrepare(): void {
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch?.();
    }

    /**
     * Holds the prepare barrier for one pass: matches the run's assets to the
     * manifest (relisting the workspace once for unindexed ones), then waits
     * for every guest's asset sync and staged patch alongside the host's own.
     * Returns `'synced'` when assets were transferred, so the caller re-reads
     * the buffer, which may have changed during the transfer, and
     * `'cancelled'` when the barrier was cancelled without a failure.
     */
    async prepareGuests(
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
