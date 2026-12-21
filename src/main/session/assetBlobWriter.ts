import { createHash, randomUUID, type Hash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { MAX_ASSET_BYTES } from './assetHelpers';

/**
 * Streaming temp-file writer with incremental SHA-256 verification so large
 * asset downloads never accumulate full file buffers in Node RAM.
 */
export interface AssetBlobWriter {
    readonly expectedSha256: string;
    readonly maxBytes: number;
    readonly receivedBytes: number;
    writeChunk: (offset: number, data: Uint8Array) => Promise<void>;
    finish: () => Promise<string>;
    abort: () => Promise<void>;
}

/** Streams an asset into `writer` from the Host until done or `signal` aborts. */
export type StreamBlobToWriter = (
    writer: AssetBlobWriter,
    signal: AbortSignal,
) => Promise<void>;

/** Create a streaming disk writer that hashes chunks incrementally and atomically renames on finish. */
export async function createAssetBlobWriter(
    dest: string,
    sha256: string,
    maxBytes: number,
): Promise<AssetBlobWriter> {
    const expected = sha256.toLowerCase();
    const capped = Math.min(MAX_ASSET_BYTES, Math.max(maxBytes, 0));
    const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await fsp.open(tmp, 'w');
    const hash: Hash = createHash('sha256');
    let closed = false;
    let receivedBytes = 0;
    let opQueue: Promise<unknown> = Promise.resolve();

    const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
        const task = opQueue.then(fn, fn);
        opQueue = task.catch(() => {});
        return task;
    };

    const cleanupTmpNow = async () => {
        if (!closed) {
            closed = true;
            await handle.close().catch(() => {});
        }
        await fsp.rm(tmp, { force: true }).catch(() => {});
    };

    return {
        abort: () => runSerialized(cleanupTmpNow),
        expectedSha256: expected,
        finish: () =>
            runSerialized(async () => {
                if (closed) {
                    throw new Error('Asset writer already closed');
                }
                closed = true;
                await handle.close();
                const actual = hash.digest('hex');
                if (actual !== expected) {
                    await fsp.rm(tmp, { force: true }).catch(() => {});
                    throw new Error(
                        `Asset hash mismatch: expected ${expected}, got ${actual}`,
                    );
                }
                if (fs.existsSync(dest)) {
                    await fsp.rm(tmp, { force: true }).catch(() => {});
                } else {
                    try {
                        await fsp.rename(tmp, dest);
                    } catch (err) {
                        await fsp.rm(tmp, { force: true }).catch(() => {});
                        if (!fs.existsSync(dest)) {
                            throw err;
                        }
                    }
                }
                return dest;
            }),
        maxBytes: capped,
        get receivedBytes() {
            return receivedBytes;
        },
        writeChunk: (offset: number, data: Uint8Array) =>
            runSerialized(async () => {
                if (closed) {
                    throw new Error('Asset writer already closed');
                }
                const nextTotal = receivedBytes + data.byteLength;
                if (offset !== receivedBytes || nextTotal > capped) {
                    await cleanupTmpNow();
                    throw new Error(
                        `Invalid asset chunk offset/size (${offset}, +${data.byteLength})`,
                    );
                }
                if (data.byteLength > 0) {
                    await handle.write(data, 0, data.byteLength, offset);
                    hash.update(data);
                    receivedBytes = nextTotal;
                }
            }),
    };
}

/** Best-effort LRU eviction (and stale `.tmp` sweep) when cached blobs exceed `maxBlobCacheBytes`. */
export async function evictOldBlobs(
    blobsDir: string,
    maxBlobCacheBytes: number,
): Promise<void> {
    try {
        const names = await fsp.readdir(blobsDir);
        const entries: Array<{
            filePath: string;
            mtimeMs: number;
            size: number;
        }> = [];
        let total = 0;
        const nowMs = Date.now();
        for (const name of names) {
            const filePath = path.join(blobsDir, name);
            if (name.endsWith('.tmp')) {
                try {
                    const stat = await fsp.stat(filePath);
                    if (nowMs - stat.mtimeMs > 60_000) {
                        await fsp.rm(filePath, { force: true }).catch(() => {});
                    }
                } catch {
                    // Ignore concurrently removed temp files.
                }
                continue;
            }
            if (!/^[a-f0-9]{64}$/.test(name)) {
                continue;
            }
            try {
                const stat = await fsp.stat(filePath);
                total += stat.size;
                entries.push({
                    filePath,
                    mtimeMs: stat.mtimeMs,
                    size: stat.size,
                });
            } catch {
                // Ignore concurrently removed blobs.
            }
        }
        if (total <= maxBlobCacheBytes) {
            return;
        }
        entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const entry of entries) {
            if (total <= maxBlobCacheBytes) {
                break;
            }
            await fsp.rm(entry.filePath, { force: true }).catch(() => {});
            total -= entry.size;
        }
    } catch {
        // Best-effort cache eviction.
    }
}
