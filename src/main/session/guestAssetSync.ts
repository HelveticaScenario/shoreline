import { randomUUID } from 'node:crypto';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
} from '../../shared/sessionTypes';
import type { AssetBlobWriter } from './assetBlobWriter';
import type { GuestAssetCache } from './guestAssetCache';
import {
    partitionCached,
    runGuestPrepare,
    totalBytes,
} from './guestPrepareAssets';
import type { GuestTransport } from './guestTransport';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
} from './progressThrottle';
import type { ControlMessage } from './protocolSchemas';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface GuestAssetSyncDeps {
    assetCache: GuestAssetCache;
    transport: GuestTransport;
    bridge: SessionHostBridge;
    sendControl: (msg: ControlMessage) => void;
    emitState: () => void;
    isDisposed: () => boolean;
    getSelf: () => { peerId: string; name: string };
}

export type StreamBlobFromHost = (
    writer: AssetBlobWriter,
    onChunkBytes: (bytes: number) => void,
    signal?: AbortSignal,
) => Promise<void>;

/**
 * This guest's own asset downloads: the host's prepare barrier for a run,
 * and assets it fetches on its own for a patch or a file. It keeps the
 * download banner state that `effective` merges into the host's.
 */
export class GuestAssetSync {
    private localAssetSync: SessionAssetSyncState | null = null;
    private localEnsureAc: AbortController | null = null;
    private activePrepare: { syncId: string; ac: AbortController } | null =
        null;

    readonly streamBlobFromHost: StreamBlobFromHost;

    constructor(private readonly deps: GuestAssetSyncDeps) {
        this.streamBlobFromHost = (writer, onChunkBytes, signal) =>
            deps.transport.streamAssetFromHost(writer, onChunkBytes, signal);
    }

    /**
     * The banner state to show: the host's, with this guest's own byte count
     * when it is the only peer syncing and ahead of the host's last report.
     */
    effective(
        hostSync: SessionAssetSyncState | null,
    ): SessionAssetSyncState | null {
        const { peerId } = this.deps.getSelf();
        if (hostSync) {
            if (
                this.localAssetSync &&
                this.localAssetSync.syncId === hostSync.syncId &&
                hostSync.peers.length === 1 &&
                hostSync.peers[0].peerId === peerId &&
                this.localAssetSync.bytesDone > hostSync.bytesDone
            ) {
                const bytesDone = Math.min(
                    hostSync.bytesTotal,
                    this.localAssetSync.bytesDone,
                );
                return {
                    ...hostSync,
                    bytesDone,
                    peers: [
                        {
                            ...hostSync.peers[0],
                            bytesDone,
                        },
                    ],
                };
            }
            return hostSync;
        }
        return this.localAssetSync;
    }

    /** The asset sync banner state for this peer's own download. */
    singlePeerAssetSync(
        syncId: string,
        bufferPath: string,
        assetCount: number,
        bytesDone: number,
        bytesTotal: number,
        error?: string,
    ): SessionAssetSyncState {
        const { name, peerId } = this.deps.getSelf();
        const total = Math.max(0, bytesTotal);
        const done = Math.min(bytesTotal, Math.max(0, bytesDone));
        return {
            assetCount,
            bufferPath,
            bytesDone: done,
            bytesTotal: total,
            peers: [
                {
                    bytesDone: done,
                    bytesTotal: total,
                    done: false,
                    ...(error ? { error: error.slice(0, 512) } : {}),
                    name,
                    peerId,
                },
            ],
            syncId,
        };
    }

    setLocal(state: SessionAssetSyncState): void {
        this.localAssetSync = state;
        this.deps.emitState();
    }

    /** Clears the banner when it still shows `syncId`. */
    clearLocal(syncId: string): void {
        if (this.localAssetSync?.syncId === syncId) {
            this.localAssetSync = null;
            this.deps.emitState();
        }
    }

    onCancelPrepareAssets(syncId: string): void {
        if (this.activePrepare && this.activePrepare.syncId === syncId) {
            this.activePrepare.ac.abort();
            this.activePrepare = null;
        }
        this.clearLocal(syncId);
        this.deps.bridge.discardPreparedSessionPatch?.();
    }

    onPrepareAssets(
        syncId: string,
        bufferPath: string,
        assets: readonly AssetManifestEntry[],
        source?: string,
    ): void {
        if (this.activePrepare) {
            this.activePrepare.ac.abort();
        }
        this.deps.bridge.discardPreparedSessionPatch?.();
        const ac = new AbortController();
        this.activePrepare = { ac, syncId };
        runGuestPrepare(
            {
                ...this.deps,
                assetSync: this,
                onSettled: () => {
                    if (this.activePrepare?.ac === ac) {
                        this.activePrepare = null;
                    }
                },
            },
            { assets, bufferPath, source, syncId },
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
        if (this.localAssetSync) {
            this.localAssetSync = null;
            this.deps.emitState();
        }
        return true;
    }

    /** Downloads `entries`, showing a banner labelled `labelPath` while any are missing. */
    async ensureEntriesWithLocalBanner(
        entries: readonly AssetManifestEntry[],
        labelPath: string,
    ): Promise<void> {
        const { assetCache, isDisposed } = this.deps;
        const { missing, cached } = partitionCached(assetCache, entries);
        const streamBlob = this.streamBlobFromHost;

        if (missing.length === 0) {
            await assetCache.ensureAssetsWithProgress(cached, streamBlob);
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
                this.setLocal(
                    this.singlePeerAssetSync(
                        syncId,
                        labelPath,
                        missing.length,
                        p.bytesDone,
                        p.bytesTotal,
                    ),
                );
            },
            PROGRESS_INTERVAL_MS,
        );
        const onProgress = (bytesDone: number, bytesTotal: number) => {
            if (isDisposed() || ac.signal.aborted) {
                throttle.cancel();
                return;
            }
            throttle.push({ bytesDone, bytesTotal });
        };

        throttle.flush({ bytesDone: 0, bytesTotal: totalBytes(missing) });

        try {
            const [missingRes, cachedRes] = await Promise.all([
                assetCache.ensureAssetsWithProgress(
                    missing,
                    streamBlob,
                    onProgress,
                    ac.signal,
                ),
                cached.length > 0
                    ? assetCache.ensureAssetsWithProgress(
                          cached,
                          streamBlob,
                          undefined,
                          ac.signal,
                      )
                    : Promise.resolve({
                          bytesDone: 0,
                          bytesTotal: 0,
                          error: undefined as string | undefined,
                      }),
            ]);
            const err = missingRes.error ?? cachedRes.error;
            if (ac.signal.aborted) {
                throw new Error('Asset sync cancelled');
            }
            if (err) {
                throw new Error(err);
            }
        } finally {
            throttle.cancel();
            if (this.localEnsureAc === ac) {
                this.localEnsureAc = null;
            }
            this.clearLocal(syncId);
        }
    }

    dispose(): void {
        if (this.activePrepare) {
            this.activePrepare.ac.abort();
            this.activePrepare = null;
        }
        if (this.localEnsureAc) {
            this.localEnsureAc.abort();
            this.localEnsureAc = null;
        }
        this.localAssetSync = null;
    }
}
