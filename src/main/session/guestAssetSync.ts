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
    runGuestPrepare,
    totalBytes,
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
 * This guest's own asset downloads: the host's prepare barrier for a run,
 * and assets it fetches on its own for a patch or a file.
 */
export class GuestAssetSync {
    private ownDownload: SessionAssetSyncState | null = null;
    private localEnsureAc: AbortController | null = null;
    private activePrepare: { syncId: string; ac: AbortController } | null =
        null;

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
            isOwnDownload: true,
            peers: [{ bytesDone, bytesTotal, done: false, name, peerId }],
            syncId,
        };
    }

    onCancelPrepareAssets(syncId: string): void {
        if (this.activePrepare?.syncId === syncId) {
            this.activePrepare.ac.abort();
            this.activePrepare = null;
        }
        this.deps.bridge.discardPreparedSessionPatch();
    }

    onPrepareAssets(request: GuestPrepareRequest): void {
        const superseded = this.activePrepare;
        this.deps.bridge.discardPreparedSessionPatch();
        const ac = new AbortController();
        this.activePrepare = { ac, syncId: request.syncId };
        runGuestPrepare(
            {
                ...this.deps,
                onSettled: () => {
                    if (this.activePrepare?.ac === ac) {
                        this.activePrepare = null;
                    }
                },
            },
            request,
            ac,
        );
        // The new prepare already waits for the downloads it shares with the
        // superseded one, so those carry on.
        superseded?.ac.abort();
    }

    /**
     * Downloads `assets`, showing a banner while any are missing, until
     * `ended` aborts.
     */
    async ensureEntriesWithLocalBanner(
        assets: readonly AssetManifestEntry[],
        ended?: AbortSignal,
    ): Promise<void> {
        const { assetCache, isDisposed, streamBlob } = this.deps;
        const entries = partitionCached(assetCache, assets);
        const assetCount = entries.missing.length;
        if (assetCount === 0) {
            await assetCache.ensureAssetsWithProgress(assets, streamBlob);
            return;
        }

        const syncId = randomUUID();
        const ac = new AbortController();
        this.localEnsureAc = ac;
        const signal = ended ? AbortSignal.any([ac.signal, ended]) : ac.signal;
        const throttle = createProgressThrottle(
            (p: { bytesDone: number; bytesTotal: number }) => {
                if (isDisposed() || signal.aborted) {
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
                    if (!signal.aborted) {
                        throttle.push({ bytesDone, bytesTotal });
                    }
                },
                signal,
            );
            if (signal.aborted) {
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

    dispose(): void {
        this.activePrepare?.ac.abort();
        this.activePrepare = null;
        this.localEnsureAc?.abort();
        this.localEnsureAc = null;
        this.ownDownload = null;
    }
}
