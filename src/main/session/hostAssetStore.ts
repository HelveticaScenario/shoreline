import type * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { AssetManifestEntry } from '../../shared/sessionTypes';
import {
    ASSET_CHUNK_SIZE,
    MAX_ASSET_BYTES,
    MAX_CONCURRENT_IO,
    collectAssetFiles,
    mapConcurrent,
    sha256File,
} from './assetHelpers';

import type { SessionChannels } from './protocol';

const MAX_CONCURRENT_ASSET_STREAMS_PER_GUEST = 6;

interface StatCacheEntry {
    mtimeMs: number;
    size: number;
    sha256: string;
}

/**
 * Host-side content-addressed asset indexer.
 * Caches SHA-256 hashes by `(mtimeMs, size)` so workspace rescans are fast,
 * serializes concurrent rebuilds, prunes deleted paths, and serves chunked
 * reads by `sha256` for on-demand streaming.
 */
export class HostAssetStore {
    private readonly statCache = new Map<string, StatCacheEntry>();
    private readonly hashToAbsPath = new Map<string, string>();
    private manifest: AssetManifestEntry[] = [];
    private ready = false;
    private inFlight: Promise<AssetManifestEntry[]> | null = null;
    private pendingTree: readonly FileTreeEntry[] | null = null;

    constructor(private readonly workspaceRoot: string) {}

    isReady(): boolean {
        return this.ready;
    }

    /** Wait for any active manifest build to settle and return the current manifest. */
    async waitReady(): Promise<AssetManifestEntry[]> {
        if (this.inFlight) {
            await this.inFlight;
        }
        return this.manifest;
    }

    rebuildManifest(
        tree: readonly FileTreeEntry[],
    ): Promise<AssetManifestEntry[]> {
        this.pendingTree = tree;
        if (this.inFlight) {
            return this.inFlight;
        }
        this.inFlight = this.drainRebuilds().finally(() => {
            this.inFlight = null;
        });
        return this.inFlight;
    }

    private async drainRebuilds(): Promise<AssetManifestEntry[]> {
        while (this.pendingTree !== null) {
            const tree = this.pendingTree;
            this.pendingTree = null;
            await this.computeManifest(tree);
            this.ready = true;
        }
        return this.manifest;
    }

    private async computeManifest(
        tree: readonly FileTreeEntry[],
    ): Promise<void> {
        const files: Array<{ path: string; kind: AssetManifestEntry['kind'] }> =
            [];
        collectAssetFiles(tree, files);

        const nextManifest: AssetManifestEntry[] = [];
        const nextHashMap = new Map<string, string>();
        const livePaths = new Set<string>();
        for (const item of files) {
            livePaths.add(item.path);
        }

        await mapConcurrent(files, MAX_CONCURRENT_IO, async (item) => {
            const absPath = path.join(this.workspaceRoot, item.path);
            let stat: fs.Stats;
            try {
                stat = await fsp.stat(absPath);
            } catch {
                return;
            }
            if (stat.size > MAX_ASSET_BYTES) {
                console.warn(
                    `[session] skipping oversized asset "${item.path}" (${stat.size} bytes > ${MAX_ASSET_BYTES} limit)`,
                );
                return;
            }
            const cached = this.statCache.get(item.path);
            let sha256: string;
            if (
                cached &&
                cached.mtimeMs === stat.mtimeMs &&
                cached.size === stat.size
            ) {
                sha256 = cached.sha256;
            } else {
                try {
                    sha256 = await sha256File(absPath);
                } catch {
                    return;
                }
                this.statCache.set(item.path, {
                    mtimeMs: stat.mtimeMs,
                    sha256,
                    size: stat.size,
                });
            }
            nextHashMap.set(sha256, absPath);
            nextManifest.push({
                kind: item.kind,
                path: item.path,
                sha256,
                size: stat.size,
            });
        });

        for (const key of this.statCache.keys()) {
            if (!livePaths.has(key)) {
                this.statCache.delete(key);
            }
        }
        this.hashToAbsPath.clear();
        for (const [k, v] of nextHashMap) {
            this.hashToAbsPath.set(k, v);
        }
        this.manifest = nextManifest;
    }

    getManifest(): AssetManifestEntry[] {
        return this.manifest;
    }

    resolvePathByHash(sha256: string): string | null {
        return this.hashToAbsPath.get(sha256) ?? null;
    }

    async *readChunks(
        sha256: string,
        signal?: AbortSignal,
    ): AsyncGenerator<{ offset: number; data: Uint8Array }> {
        const absPath = this.hashToAbsPath.get(sha256);
        if (!absPath) {
            throw new Error(`Unknown asset hash: ${sha256}`);
        }
        const handle = await fsp.open(absPath, 'r');
        try {
            const buf = Buffer.allocUnsafe(ASSET_CHUNK_SIZE);
            let offset = 0;
            while (true) {
                if (signal?.aborted) {
                    break;
                }
                const { bytesRead } = await handle.read(
                    buf,
                    0,
                    ASSET_CHUNK_SIZE,
                    offset,
                );
                if (bytesRead === 0) {
                    break;
                }
                yield {
                    data: new Uint8Array(buf.subarray(0, bytesRead)).slice(),
                    offset,
                };
                offset += bytesRead;
            }
        } finally {
            await handle.close();
        }
    }

    async streamToGuest(
        channels: SessionChannels,
        activeStreams: Map<string, AbortController>,
        reqId: string,
        sha256: string,
        isDisposed: () => boolean,
    ): Promise<void> {
        if (
            activeStreams.has(reqId) ||
            activeStreams.size >= MAX_CONCURRENT_ASSET_STREAMS_PER_GUEST
        ) {
            channels.sendControl({
                error: 'Too many concurrent asset downloads',
                ok: false,
                reqId,
                type: 'assetEnd',
            });
            return;
        }
        const ac = new AbortController();
        activeStreams.set(reqId, ac);
        try {
            if (!this.resolvePathByHash(sha256)) {
                await this.waitReady();
            }
            // A link delivers in order, so a note someone plays waits behind the
            // chunks still in the network. More go out at once while they arrive
            // as fast as the fastest did, and fewer as they slow each other
            // down, which leaves about one of them waiting there.
            let atOnce = 1;
            let fastest = Infinity;
            const onTheWay: Array<Promise<boolean>> = [];
            for await (const chunk of this.readChunks(sha256, ac.signal)) {
                if (
                    ac.signal.aborted ||
                    isDisposed() ||
                    channels.socket.destroyed
                ) {
                    return;
                }
                channels.sendAssetChunk({
                    data: chunk.data,
                    offset: chunk.offset,
                    reqId,
                });
                const sentAt = performance.now();
                onTheWay.push(
                    channels.socket.flush().then((arrived) => {
                        const took = performance.now() - sentAt;
                        fastest = Math.min(fastest, took);
                        atOnce += 1 / atOnce + fastest / took - 1;
                        return arrived;
                    }),
                );
                while (onTheWay.length + 1 > atOnce) {
                    if (!(await onTheWay.shift())) {
                        return;
                    }
                }
            }
            if (!ac.signal.aborted) {
                channels.sendControl({
                    ok: true,
                    reqId,
                    type: 'assetEnd',
                });
            }
        } catch (err) {
            if (!ac.signal.aborted) {
                channels.sendControl({
                    error: err instanceof Error ? err.message : String(err),
                    ok: false,
                    reqId,
                    type: 'assetEnd',
                });
            }
        } finally {
            if (activeStreams.get(reqId) === ac) {
                activeStreams.delete(reqId);
            }
        }
    }
}
