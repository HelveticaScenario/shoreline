import { normalizeSessionRelPath } from '../../shared/sessionPaths';
import type { AssetManifestEntry } from '../../shared/sessionTypes';
import type { AssetBlobWriter } from './assetBlobWriter';
import { mapConcurrent } from './assetHelpers';

const MAX_CONCURRENT_PREPARE_DOWNLOADS = 2;

/** Adds `entries` under their normalized paths, skipping unsafe ones. */
export function addManifestEntries(
    byPath: Map<string, AssetManifestEntry>,
    byLowerPath: Map<string, AssetManifestEntry>,
    entries: readonly AssetManifestEntry[],
): void {
    for (const entry of entries) {
        try {
            const clean = normalizeSessionRelPath(entry.path);
            const normalized = { ...entry, path: clean };
            byPath.set(clean, normalized);
            byLowerPath.set(clean.toLowerCase(), normalized);
        } catch {
            // Skip unsafe paths.
        }
    }
}

/**
 * Adds `entries` to `pinned` under their normalized paths, so a manifest
 * update keeps them while a prepare is fetching them. Returns the unpin.
 */
export function pinManifestEntries(
    pinned: Map<string, AssetManifestEntry>,
    entries: readonly AssetManifestEntry[],
): () => void {
    const pinnedKeys: string[] = [];
    for (const entry of entries) {
        try {
            const clean = normalizeSessionRelPath(entry.path);
            pinned.set(clean, {
                ...entry,
                path: clean,
            });
            pinnedKeys.push(clean);
        } catch {
            // Ignore unsafe paths.
        }
    }
    return () => {
        for (const key of pinnedKeys) {
            pinned.delete(key);
        }
    };
}

/** A blob download in flight, with the listeners following its bytes. */
export interface InFlightBlob {
    promise: Promise<string>;
    receivedBytes: number;
    listeners: Set<(delta: number) => void>;
}

export function createInFlightBlob(): InFlightBlob {
    return {
        listeners: new Set(),
        promise: Promise.resolve(''),
        receivedBytes: 0,
    };
}

/** `writer`, reporting each written chunk's size to `record`'s listeners. */
export function progressReportingWriter(
    writer: AssetBlobWriter,
    record: InFlightBlob,
): AssetBlobWriter {
    const origWriteChunk = writer.writeChunk;
    return {
        abort: () => writer.abort(),
        expectedSha256: writer.expectedSha256,
        finish: () => writer.finish(),
        maxBytes: writer.maxBytes,
        get receivedBytes() {
            return writer.receivedBytes;
        },
        writeChunk: async (offset, data) => {
            await origWriteChunk(offset, data);
            if (data.byteLength > 0) {
                record.receivedBytes += data.byteLength;
                for (const cb of record.listeners) {
                    cb(data.byteLength);
                }
            }
        },
    };
}

/**
 * Follows `inflight`'s bytes with `onChunkBytes` until `until` settles,
 * first crediting the bytes already received.
 */
export function followInFlightBlob(
    inflight: InFlightBlob,
    onChunkBytes: (delta: number) => void,
    until: Promise<unknown>,
): void {
    if (inflight.receivedBytes > 0) {
        onChunkBytes(inflight.receivedBytes);
    }
    inflight.listeners.add(onChunkBytes);
    void until.finally(() => {
        inflight.listeners.delete(onChunkBytes);
    });
}

/**
 * Ensures every entry with `ensureEntry`, two at a time, reporting byte-level
 * progress across both already-cached and streamed files. A failed entry is
 * logged and the first failure is returned as `error`; an aborted `signal`
 * skips the entries not started.
 */
export async function ensureEntriesWithProgress(
    entries: readonly AssetManifestEntry[],
    ensureEntry: (
        entry: AssetManifestEntry,
        onDelta: (delta: number) => void,
    ) => Promise<unknown>,
    onProgress?: (bytesDone: number, bytesTotal: number) => void,
    signal?: AbortSignal,
): Promise<{ bytesDone: number; bytesTotal: number; error?: string }> {
    const bytesTotal = entries.reduce(
        (sum, entry) => sum + Math.max(0, entry.size),
        0,
    );
    let bytesDone = 0;
    let firstError: string | undefined;

    const report = () => {
        onProgress?.(Math.min(bytesDone, bytesTotal), bytesTotal);
    };
    report();

    await mapConcurrent(
        entries,
        MAX_CONCURRENT_PREPARE_DOWNLOADS,
        async (entry) => {
            if (signal?.aborted) {
                return;
            }
            const targetSha = entry.sha256.toLowerCase();
            const entrySize = Math.max(0, entry.size);
            let credited = 0;
            const onDelta = (delta: number) => {
                const nextCredited = Math.min(entrySize, credited + delta);
                bytesDone += nextCredited - credited;
                credited = nextCredited;
                report();
            };
            try {
                await ensureEntry(entry, onDelta);
                if (credited < entrySize) {
                    bytesDone += entrySize - credited;
                    credited = entrySize;
                    report();
                }
            } catch (err) {
                if (signal?.aborted) {
                    return;
                }
                if (!firstError) {
                    firstError =
                        err instanceof Error ? err.message : String(err);
                }
                console.warn(
                    `[session] failed to pre-sync asset "${entry.path}" (${targetSha}):`,
                    err,
                );
            }
        },
    );

    return {
        bytesDone: Math.min(bytesDone, bytesTotal),
        bytesTotal,
        ...(firstError ? { error: firstError } : {}),
    };
}
