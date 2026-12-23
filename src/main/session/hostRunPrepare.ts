import type { AssetManifestEntry } from '../../shared/sessionTypes';
import { reportRunActivity } from '../runActivity';
import {
    cleanAssetLiteral,
    findReferencedManifestEntries,
    indexManifest,
    lookupManifestEntry,
} from './assetHelpers';
import type { HostAssetBarrier } from './hostAssetBarrier';
import type { HostAssetStore } from './hostAssetStore';
import type { HostFileStore } from './hostFileStore';
import type { HostPeerRegistry } from './hostPeers';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface HostRunPrepareDeps {
    bridge: SessionHostBridge;
    files: HostFileStore;
    assetStore: HostAssetStore;
    assetBarrier: HostAssetBarrier;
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

/** Has every peer fetch a run's assets and stage its patch before it commits. */
export class HostRunPrepare {
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();
    private hostPrepareAc: AbortController | null = null;

    constructor(private readonly deps: HostRunPrepareDeps) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
    }

    isActive(): boolean {
        return this.deps.assetBarrier.isActive() || this.hostPrepareAc !== null;
    }

    /** Stops the host's own part and discards its staged patch. */
    abortHost(): void {
        this.hostPrepareAc?.abort();
        this.hostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    /** Stops it on every peer; returns whether the guests were preparing. */
    cancel(): boolean {
        this.abortHost();
        return this.deps.assetBarrier.cancel();
    }

    /**
     * Holds the prepare barrier: matches the run's assets to the manifest
     * (relisting the workspace once for unindexed ones), then waits for every
     * guest's asset sync and staged patch alongside the host's own. Returns
     * `'cancelled'` when the barrier was cancelled without a failure.
     */
    async prepare(
        bufferPath: string,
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
        this.hostPrepareAc?.abort();
        this.hostPrepareAc = hostPrepareAc;
        const barrierPromise = deps.assetBarrier.prepare(
            bufferPath,
            matched.entries,
            deps.peerRegistry.guests,
            effectiveSource,
        );
        const hostPreparePromise = deps.bridge.prepareSessionPatch(
            bufferPath,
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
            if (this.hostPrepareAc === hostPrepareAc) {
                this.hostPrepareAc = null;
            }
        }
    }
}
