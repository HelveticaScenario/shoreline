import { randomUUID } from 'node:crypto';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
} from '../../shared/sessionTypes';
import type { StreamBlobToWriter } from './assetBlobWriter';
import type { GuestAssetCache } from './guestAssetCache';
import {
    ensurePartitioned,
    partitionCached,
    runGuestFetch,
    runGuestPrepare,
    totalBytes,
    type GuestFetchRequest,
    type GuestPrepareRequest,
} from './guestPrepareAssets';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
} from './progressThrottle';
import type { ControlMessage } from './protocolSchemas';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface GuestAssetSyncDeps {
    assetCache: GuestAssetCache;
    streamBlob: StreamBlobToWriter;
    bridge: SessionHostBridge;
    sendControl: (msg: ControlMessage) => void;
    emitState: () => void;
    isDisposed: () => boolean;
    getSelf: () => { peerId: string; name: string };
}

/**
 * This guest's own asset downloads: the host's prepare barrier for a run, what
 * an update that waits its turn needs, and assets it fetches on its own for a
 * patch or a file.
 */
export class GuestAssetSync {
    private ownDownload: SessionAssetSyncState | null = null;
    private localEnsureAc: AbortController | null = null;
    /** The prepare under way. */
    private activePrepare: AbortController | null = null;
    /** The latest prepare, whose patch stays staged once it is done. */
    private lastPrepareId: string | null = null;
    /** The downloads for updates that wait for their turn, by sync id. */
    private readonly fetches = new Map<string, AbortController>();

    constructor(private readonly deps: GuestAssetSyncDeps) {}

    /** The banner state of a download this guest started itself; the host reports a barrier's. */
    getOwnDownload(): SessionAssetSyncState | null {
        return this.ownDownload;
    }

    private setOwnDownload(state: SessionAssetSyncState | null): void {
        this.ownDownload = state;
        this.deps.emitState();
    }

    private ownDownloadState(
        syncId: string,
        assetCount: number,
        bytesDone: number,
        bytesTotal: number,
    ): SessionAssetSyncState {
        const { name, peerId } = this.deps.getSelf();
        return {
            assetCount,
            bytesDone,
            bytesTotal,
            peers: [{ bytesDone, bytesTotal, done: false, name, peerId }],
            syncId,
        };
    }

    onCancelPrepareAssets(syncId: string): void {
        const fetching = this.fetches.get(syncId);
        if (fetching) {
            this.fetches.delete(syncId);
            fetching.abort();
            return;
        }
        if (this.lastPrepareId !== syncId) {
            return;
        }
        this.activePrepare?.abort();
        this.activePrepare = null;
        this.deps.bridge.discardPreparedSessionPatch();
    }

    onPrepareAssets(request: GuestPrepareRequest): void {
        const superseded = this.activePrepare;
        this.deps.bridge.discardPreparedSessionPatch();
        const ac = new AbortController();
        this.activePrepare = ac;
        this.lastPrepareId = request.syncId;
        runGuestPrepare(
            {
                ...this.deps,
                onSettled: () => {
                    if (this.activePrepare === ac) {
                        this.activePrepare = null;
                    }
                },
            },
            request,
            ac,
        );
        // The new prepare already waits for the downloads it shares with the
        // superseded one, so those carry on.
        superseded?.abort();
    }

    /** Downloads assets for an update that waits, whatever else is prepared. */
    onFetchAssets(request: GuestFetchRequest): void {
        const ac = new AbortController();
        this.fetches.set(request.syncId, ac);
        runGuestFetch(
            {
                ...this.deps,
                onSettled: () => this.fetches.delete(request.syncId),
            },
            request,
            ac,
        );
    }

    /** Cancels this guest's own download; returns whether one was running. */
    cancelLocal(): boolean {
        if (!this.localEnsureAc) {
            return false;
        }
        this.localEnsureAc.abort();
        this.localEnsureAc = null;
        if (this.ownDownload) {
            this.setOwnDownload(null);
        }
        return true;
    }

    /** Downloads `assets`, showing a banner while any are missing. */
    async ensureEntriesWithLocalBanner(
        assets: readonly AssetManifestEntry[],
    ): Promise<void> {
        const { assetCache, isDisposed, streamBlob } = this.deps;
        const entries = partitionCached(assetCache, assets);
        const assetCount = entries.missing.length;
        if (assetCount === 0) {
            await assetCache.ensureAssetsWithProgress(assets, streamBlob);
            return;
        }

        const syncId = `local:${randomUUID()}`;
        const ac = new AbortController();
        this.localEnsureAc = ac;
        const throttle = createProgressThrottle(
            (p: { bytesDone: number; bytesTotal: number }) => {
                if (isDisposed() || ac.signal.aborted) {
                    return;
                }
                this.setOwnDownload(
                    this.ownDownloadState(
                        syncId,
                        assetCount,
                        p.bytesDone,
                        p.bytesTotal,
                    ),
                );
            },
            PROGRESS_INTERVAL_MS,
        );
        throttle.flush({
            bytesDone: 0,
            bytesTotal: totalBytes(entries.missing),
        });

        try {
            const { error } = await ensurePartitioned(
                assetCache,
                entries,
                streamBlob,
                (bytesDone, bytesTotal) => {
                    if (!ac.signal.aborted) {
                        throttle.push({ bytesDone, bytesTotal });
                    }
                },
                ac.signal,
            );
            if (ac.signal.aborted) {
                throw new Error('Asset sync cancelled');
            }
            if (error) {
                throw new Error(error);
            }
        } finally {
            throttle.cancel();
            if (this.localEnsureAc === ac) {
                this.localEnsureAc = null;
            }
            if (this.ownDownload?.syncId === syncId) {
                this.setOwnDownload(null);
            }
        }
    }

    /** Ends what the host asked for, once it no longer waits for this guest. */
    dropHostRequests(): void {
        this.activePrepare?.abort();
        this.activePrepare = null;
        this.fetches.forEach((ac) => ac.abort());
        this.fetches.clear();
    }

    dispose(): void {
        this.dropHostRequests();
        this.localEnsureAc?.abort();
        this.localEnsureAc = null;
        this.ownDownload = null;
    }
}
