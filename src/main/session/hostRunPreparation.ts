import { reportRunActivity } from '../runActivity';
import type { HostAssetBarrier } from './hostAssetBarrier';
import type { HostPeerRegistry } from './hostPeers';
import type { HostRunAssets } from './hostRunAssets';
import type { SessionHostBridge } from './sessionTypesInternal';

interface HostRunPreparationDeps {
    assetBarrier: HostAssetBarrier;
    bridge: SessionHostBridge;
    peerRegistry: HostPeerRegistry;
}

/** Has the host and every guest stage the patch of a run, before it commits. */
export class HostRunPreparation {
    private hostPrepareAc: AbortController | null = null;

    constructor(
        private readonly deps: HostRunPreparationDeps,
        private readonly runAssets: HostRunAssets,
    ) {}

    /** Whether the host or a guest is preparing a run. */
    get isActive(): boolean {
        return this.deps.assetBarrier.isActive() || this.hostPrepareAc !== null;
    }

    /** Discards the host's staged patch. */
    abort(): void {
        this.hostPrepareAc?.abort();
        this.hostPrepareAc = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    /** Ends what the host and the guests prepare. Returns whether guests did. */
    drop(): boolean {
        if (!this.isActive) {
            return false;
        }
        this.abort();
        return this.deps.assetBarrier.cancel();
    }

    /**
     * Holds the prepare barrier: waits for every guest's assets and staged
     * patch alongside the host's own. Returns `'cancelled'` when the barrier
     * was cancelled without a failure.
     */
    async prepare(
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
        this.hostPrepareAc?.abort();
        this.hostPrepareAc = hostPrepareAc;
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
            if (this.hostPrepareAc === hostPrepareAc) {
                this.hostPrepareAc = null;
            }
        }
    }
}
