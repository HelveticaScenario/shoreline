import type { AssetManifestEntry } from '../../shared/sessionTypes';
import type { GuestAssetCache } from './guestAssetCache';
import type { GuestAssetSync } from './guestAssetSync';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
} from './progressThrottle';
import type { ControlMessage } from './protocolSchemas';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface GuestPrepareDeps {
    assetCache: GuestAssetCache;
    bridge: SessionHostBridge;
    assetSync: GuestAssetSync;
    sendControl: (msg: ControlMessage) => void;
    isDisposed: () => boolean;
    /** Runs when the prepare completes or fails (not when aborted while prewarming). */
    onSettled: () => void;
}

export interface GuestPrepareRequest {
    syncId: string;
    bufferPath: string;
    assets: readonly AssetManifestEntry[];
    source?: string;
}

/** A split of `entries` into blobs this guest lacks and blobs it already caches. */
export function partitionCached(
    assetCache: GuestAssetCache,
    entries: readonly AssetManifestEntry[],
): { missing: AssetManifestEntry[]; cached: AssetManifestEntry[] } {
    const missing: AssetManifestEntry[] = [];
    const cached: AssetManifestEntry[] = [];
    for (const entry of entries) {
        if (assetCache.hasBlob(entry.sha256)) {
            cached.push(entry);
        } else {
            missing.push(entry);
        }
    }
    return { cached, missing };
}

export function totalBytes(entries: readonly AssetManifestEntry[]): number {
    return entries.reduce((sum, entry) => sum + Math.max(0, entry.size), 0);
}

const noTransfer = () =>
    Promise.resolve({
        bytesDone: 0,
        bytesTotal: 0,
        error: undefined as string | undefined,
    });

/**
 * This guest's side of the host's prepare barrier: fetch the run's missing
 * assets, prewarm them, and stage the patch for `source`, reporting progress
 * to the host until a final `done` report. Aborting `ac` stops the work and
 * clears this guest's banner.
 */
export function runGuestPrepare(
    deps: GuestPrepareDeps,
    request: GuestPrepareRequest,
    ac: AbortController,
): void {
    const { assetCache, assetSync, bridge, isDisposed } = deps;
    const { assets, bufferPath, source, syncId } = request;
    const { missing, cached } = partitionCached(assetCache, assets);
    const needsTransfer = missing.length > 0;
    const missingBytes = totalBytes(missing);

    const updateLocalSync = (
        bytesDone: number,
        bytesTotal: number,
        done: boolean,
        error?: string,
    ) => {
        if (!needsTransfer) {
            return;
        }
        if (done) {
            assetSync.clearLocal(syncId);
            return;
        }
        assetSync.setLocal(
            assetSync.singlePeerAssetSync(
                syncId,
                bufferPath,
                missing.length,
                bytesDone,
                bytesTotal,
                error,
            ),
        );
    };

    const throttle = createProgressThrottle(
        (p: {
            bytesDone: number;
            bytesTotal: number;
            done: boolean;
            error?: string;
            prepareFailed?: boolean;
        }) => {
            if (isDisposed() || ac.signal.aborted) {
                return;
            }
            updateLocalSync(p.bytesDone, p.bytesTotal, p.done, p.error);
            deps.sendControl({
                assetCount: missing.length,
                bytesDone: p.bytesDone,
                bytesTotal: p.bytesTotal,
                done: p.done,
                ...(p.error ? { error: p.error.slice(0, 512) } : {}),
                needsTransfer,
                ...(p.prepareFailed ? { prepareFailed: true } : {}),
                syncId,
                type: 'assetSyncProgress',
            });
        },
        PROGRESS_INTERVAL_MS,
    );

    const sendProgress = (
        bytesDone: number,
        bytesTotal: number,
        done: boolean,
        error?: string,
        force = false,
        prepareFailed = false,
    ) => {
        if (isDisposed() || ac.signal.aborted) {
            throttle.cancel();
            return;
        }
        const progress = { bytesDone, bytesTotal, done, error, prepareFailed };
        if (done || force) {
            throttle.flush(progress);
        } else {
            throttle.push(progress);
        }
    };

    ac.signal.addEventListener(
        'abort',
        () => {
            throttle.cancel();
            assetSync.clearLocal(syncId);
        },
        { once: true },
    );

    if (needsTransfer) {
        sendProgress(0, missingBytes, false, undefined, true);
    }

    const streamBlob = assetSync.streamBlobFromHost;

    void (async () => {
        const [missingRes, cachedRes] = await Promise.all([
            needsTransfer
                ? assetCache.ensureAssetsWithProgress(
                      missing,
                      streamBlob,
                      (bytesDone, bytesTotal) => {
                          sendProgress(bytesDone, bytesTotal, false);
                      },
                      ac.signal,
                  )
                : noTransfer(),
            cached.length > 0
                ? assetCache.ensureAssetsWithProgress(
                      cached,
                      streamBlob,
                      undefined,
                      ac.signal,
                  )
                : noTransfer(),
        ]);
        const error = missingRes.error ?? cachedRes.error;
        let prepareError: string | undefined;
        if (!error && !isDisposed() && !ac.signal.aborted) {
            if (needsTransfer) {
                sendProgress(
                    missingRes.bytesDone,
                    missingRes.bytesTotal,
                    false,
                    undefined,
                    true,
                );
            }
            try {
                if (bridge.prewarmAsset) {
                    for (const entry of assets) {
                        if (isDisposed() || ac.signal.aborted) {
                            return;
                        }
                        await bridge.prewarmAsset(entry);
                        await new Promise<void>((resolve) =>
                            setImmediate(resolve),
                        );
                    }
                }
                if (
                    source !== undefined &&
                    bridge.prepareSessionPatch &&
                    !isDisposed() &&
                    !ac.signal.aborted
                ) {
                    await bridge.prepareSessionPatch(
                        bufferPath,
                        source,
                        ac.signal,
                    );
                }
            } catch (err) {
                prepareError = err instanceof Error ? err.message : String(err);
            }
        }
        deps.onSettled();
        sendProgress(
            missingRes.bytesDone,
            missingRes.bytesTotal,
            true,
            error ?? prepareError,
            false,
            prepareError !== undefined,
        );
    })().catch((err) => {
        deps.onSettled();
        const msg = err instanceof Error ? err.message : String(err);
        sendProgress(0, missingBytes, true, msg);
    });
}
