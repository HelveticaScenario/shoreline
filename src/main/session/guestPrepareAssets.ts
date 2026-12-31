import type { AssetManifestEntry } from '../../shared/sessionTypes';
import type { StreamBlobToWriter } from './assetBlobWriter';
import type { GuestAssetCache } from './guestAssetCache';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
} from './progressThrottle';
import type { ControlMessage } from './protocolSchemas';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface GuestPrepareDeps {
    assetCache: GuestAssetCache;
    bridge: SessionHostBridge;
    streamBlob: StreamBlobToWriter;
    sendControl: (msg: ControlMessage) => void;
    isDisposed: () => boolean;
    /** Runs when the prepare completes or fails, or once an aborted one stops. */
    onSettled: () => void;
}

/** Assets the host asks this guest to have. */
export interface GuestFetchRequest {
    syncId: string;
    assets: readonly AssetManifestEntry[];
}

/** A patch the host asks this guest to stage, with the assets it reads. */
export interface GuestPrepareRequest extends GuestFetchRequest {
    bufferPath: string;
    source: string;
}

/** Entries split into blobs this guest lacks and blobs it already caches. */
export interface PartitionedEntries {
    missing: AssetManifestEntry[];
    cached: AssetManifestEntry[];
}

export function partitionCached(
    assetCache: GuestAssetCache,
    entries: readonly AssetManifestEntry[],
): PartitionedEntries {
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

/**
 * Downloads the missing entries and mirrors the cached ones. The byte counts
 * cover the missing entries only; `error` is the first failure of either.
 */
export async function ensurePartitioned(
    assetCache: GuestAssetCache,
    { cached, missing }: PartitionedEntries,
    streamBlob: StreamBlobToWriter,
    onProgress: (bytesDone: number, bytesTotal: number) => void,
    signal: AbortSignal,
): Promise<{ bytesDone: number; bytesTotal: number; error?: string }> {
    const [missingRes, cachedRes] = await Promise.all([
        assetCache.ensureAssetsWithProgress(
            missing,
            streamBlob,
            missing.length > 0 ? onProgress : undefined,
            signal,
        ),
        assetCache.ensureAssetsWithProgress(
            cached,
            streamBlob,
            undefined,
            signal,
        ),
    ]);
    return { ...missingRes, error: missingRes.error ?? cachedRes.error };
}

/**
 * This guest's side of the host's prepare barrier: fetch the run's missing
 * assets and stage its patch, reporting progress to the host until a final
 * `done` report. Aborting `ac` stops the work and the reports.
 */
export function runGuestPrepare(
    deps: GuestPrepareDeps,
    { assets, bufferPath, source, syncId }: GuestPrepareRequest,
    ac: AbortController,
): void {
    runGuestFetch(deps, { assets, syncId }, ac, () =>
        deps.bridge.prepareSessionPatch(bufferPath, source, assets, ac.signal),
    );
}

/**
 * Fetches the assets of `request` that this guest lacks, then runs `stage`,
 * reporting to the host as `runGuestPrepare` does.
 */
export function runGuestFetch(
    deps: GuestPrepareDeps,
    { assets, syncId }: GuestFetchRequest,
    ac: AbortController,
    stage: () => Promise<void> = () => Promise.resolve(),
): void {
    const { assetCache, isDisposed, streamBlob } = deps;
    const entries = partitionCached(assetCache, assets);
    const assetCount = entries.missing.length;
    const missingBytes = totalBytes(entries.missing);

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
            deps.sendControl({
                assetCount,
                bytesDone: p.bytesDone,
                bytesTotal: p.bytesTotal,
                done: p.done,
                ...(p.error ? { error: p.error.slice(0, 512) } : {}),
                ...(p.prepareFailed ? { prepareFailed: true } : {}),
                syncId,
                type: 'assetSyncProgress',
            });
        },
        PROGRESS_INTERVAL_MS,
    );
    ac.signal.addEventListener('abort', () => throttle.cancel(), {
        once: true,
    });

    if (assetCount > 0) {
        throttle.flush({ bytesDone: 0, bytesTotal: missingBytes, done: false });
    }

    void (async () => {
        const { error, ...bytes } = await ensurePartitioned(
            assetCache,
            entries,
            streamBlob,
            (bytesDone, bytesTotal) => {
                if (!ac.signal.aborted) {
                    throttle.push({ bytesDone, bytesTotal, done: false });
                }
            },
            ac.signal,
        );
        let prepareError: string | undefined;
        if (!error && !isDisposed() && !ac.signal.aborted) {
            if (assetCount > 0) {
                throttle.flush({ ...bytes, done: false });
            }
            try {
                await stage();
            } catch (err) {
                prepareError = err instanceof Error ? err.message : String(err);
            }
        }
        deps.onSettled();
        throttle.flush({
            ...bytes,
            done: true,
            error: error ?? prepareError,
            prepareFailed: prepareError !== undefined,
        });
    })().catch((err) => {
        deps.onSettled();
        throttle.flush({
            bytesDone: 0,
            bytesTotal: missingBytes,
            done: true,
            error: err instanceof Error ? err.message : String(err),
        });
    });
}
