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
    getPeerId: () => string;
}

/**
 * This guest's own asset downloads: the host's prepare barrier for a run,
 * and assets it fetches on its own for a patch or a file.
 */
export class GuestAssetSync {
    /** How far each download this guest started itself is, while it runs. */
    private readonly ownDownloads = new Map<
        AbortController,
        { bytesDone: number; bytesTotal: number }
    >();
    private activePrepare: { syncId: string; ac: AbortController } | null =
        null;

    constructor(private readonly deps: GuestAssetSyncDeps) {}

    /**
     * The downloads to show here: everyone's in the host's barrier, `shared`,
     * beside one row for all that this guest started itself, which only it
     * knows of.
     */
    withOwnDownload(
        shared: SessionAssetSyncState | null,
    ): SessionAssetSyncState | null {
        const peerId = this.deps.getPeerId();
        const others = shared?.peers ?? [];
        if (
            this.ownDownloads.size === 0 ||
            others.some((p) => p.peerId === peerId)
        ) {
            return shared;
        }
        let bytesDone = 0;
        let bytesTotal = 0;
        for (const download of this.ownDownloads.values()) {
            bytesDone += download.bytesDone;
            bytesTotal += download.bytesTotal;
        }
        return {
            peers: [
                ...others,
                { bytesDone, bytesTotal, done: false, peerId, reported: true },
            ],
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

    /** Cancels this guest's own downloads; returns whether any were running. */
    cancelLocal(): boolean {
        for (const ac of this.ownDownloads.keys()) {
            ac.abort();
        }
        return this.ownDownloads.size > 0;
    }

    /** Downloads `assets`, showing a banner while any are missing. */
    async ensureEntriesWithLocalBanner(
        assets: readonly AssetManifestEntry[],
    ): Promise<void> {
        const { assetCache, emitState, streamBlob } = this.deps;
        const entries = partitionCached(assetCache, assets);
        if (entries.missing.length === 0) {
            await assetCache.ensureAssetsWithProgress(assets, streamBlob);
            return;
        }

        const ac = new AbortController();
        const throttle = createProgressThrottle(
            (progress: { bytesDone: number; bytesTotal: number }) => {
                this.ownDownloads.set(ac, progress);
                emitState();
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
                (bytesDone, bytesTotal) =>
                    throttle.push({ bytesDone, bytesTotal }),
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
            this.ownDownloads.delete(ac);
            emitState();
        }
    }

    dispose(): void {
        this.activePrepare?.ac.abort();
        this.activePrepare = null;
        this.cancelLocal();
    }
}
