import { createHash, randomUUID, type Hash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { parseShoreline, stringLiteral, walkAst } from '@shoreline/lang';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { normalizeSessionRelPath } from '../../shared/sessionPaths';
import type { AssetManifestEntry } from '../../shared/sessionTypes';

/** Size of each binary chunk streamed over Hyperswarm (64 KiB). */
export const ASSET_CHUNK_SIZE = 64 * 1024;

/** Maximum single asset download size (256 MiB). */
export const MAX_ASSET_BYTES = 256 * 1024 * 1024;

/** Maximum total size of cached content-addressed blobs before LRU eviction (2 GiB). */
export const MAX_BLOB_CACHE_BYTES = 2 * 1024 * 1024 * 1024;

/** Max concurrent hashing / on-demand asset downloads. */
const MAX_CONCURRENT_IO = 4;

interface StatCacheEntry {
    mtimeMs: number;
    size: number;
    sha256: string;
}

/** Run an async mapper over `items` with at most `limit` in flight at once. */
async function mapConcurrent<T>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<void>,
): Promise<void> {
    if (items.length === 0) {
        return;
    }
    let cursor = 0;
    const worker = async () => {
        while (cursor < items.length) {
            const item = items[cursor++];
            await fn(item);
        }
    };
    const count = Math.min(Math.max(1, limit), items.length);
    await Promise.all(Array.from({ length: count }, worker));
}

async function sha256File(absPath: string): Promise<string> {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(absPath);
    for await (const chunk of stream) {
        hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
}

function collectAssetFiles(
    entries: readonly FileTreeEntry[],
    out: Array<{ path: string; kind: AssetManifestEntry['kind'] }>,
): void {
    for (const entry of entries) {
        if (entry.type === 'directory') {
            if (entry.children) {
                collectAssetFiles(entry.children, out);
            }
        } else if (entry.fileType && entry.fileType !== 'patch') {
            out.push({ kind: entry.fileType, path: entry.path });
        }
    }
}

/**
 * Extract string literal candidates from Shoreline source using `@shoreline/lang`.
 * Falls back to raw substring matching only if parsing fails catastrophically.
 */
function extractStringLiterals(source: string): string[] {
    const literals: string[] = [];
    try {
        const parsed = parseShoreline(source);
        walkAst(parsed.program, (node) => {
            const str = stringLiteral(node);
            if (str !== null && str.length > 0) {
                literals.push(str);
                return;
            }
            if (node.type === 'TemplateElement') {
                const cooked = node.value.cooked ?? node.value.raw;
                if (cooked.length > 0) {
                    literals.push(cooked);
                }
            }
        });
    } catch {
        // Fallback handled by caller when literals list is empty.
    }
    return literals;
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
}

/** Asynchronously sweep orphaned `<cacheRoot>/sessions/*` directories left by prior crashes. */
export async function cleanupStaleSessionMirrors(
    cacheRoot: string,
    keepSessionId?: string,
): Promise<void> {
    const sessionsDir = path.join(cacheRoot, 'sessions');
    try {
        const entries = await fsp.readdir(sessionsDir);
        await Promise.all(
            entries
                .filter((entry) => entry !== keepSessionId)
                .map((entry) =>
                    fsp
                        .rm(path.join(sessionsDir, entry), {
                            force: true,
                            recursive: true,
                        })
                        .catch(() => {}),
                ),
        );
    } catch {
        // Directory missing or best-effort cleanup failure.
    }
}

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

/** Function that streams an asset into `writer` from the Host. */
export type StreamBlobToWriter = (writer: AssetBlobWriter) => Promise<void>;

/**
 * Guest-side SHA-256 content-addressed blob cache and virtual workspace mirror.
 *
 * Blobs live under `<cacheRoot>/blobs/<sha256>` across sessions (with LRU size
 * eviction); each session mirrors referenced workspace paths under
 * `<cacheRoot>/sessions/<sessionId>/<relativePath>` via hardlink (falling back
 * to copy) so Rust `set_wav_workspace`, `load_wav`, `load_syx`, `load_drawing`,
 * and `mediaProtocol` resolve workspace paths without any patch rewriting.
 */
export class GuestAssetCache {
    readonly blobsDir: string;
    readonly sessionWorkspaceDir: string;
    private manifestByPath = new Map<string, AssetManifestEntry>();
    private manifestByLowerPath = new Map<string, AssetManifestEntry>();
    private readonly mirrorShaByPath = new Map<string, string>();
    private readonly inFlightBlobs = new Map<string, Promise<string>>();
    private readonly inFlightMirrors = new Map<string, Promise<string>>();
    private readonly mirrorOpQueues = new Map<string, Promise<unknown>>();
    private evictInFlight: Promise<void> | null = null;
    private disposed = false;
    private readonly maxBlobCacheBytes: number;

    constructor(
        cacheRoot: string,
        sessionId: string,
        maxBlobCacheBytes = MAX_BLOB_CACHE_BYTES,
    ) {
        this.blobsDir = path.join(cacheRoot, 'blobs');
        this.sessionWorkspaceDir = path.join(cacheRoot, 'sessions', sessionId);
        this.maxBlobCacheBytes = maxBlobCacheBytes;
        fs.mkdirSync(this.blobsDir, { recursive: true });
        fs.mkdirSync(this.sessionWorkspaceDir, { recursive: true });
        void cleanupStaleSessionMirrors(cacheRoot, sessionId);
    }

    private serializeMirrorOp<T>(
        mirrorPath: string,
        fn: () => Promise<T>,
    ): Promise<T> {
        const prev = this.mirrorOpQueues.get(mirrorPath) ?? Promise.resolve();
        const next = prev.then(fn, fn);
        const settled = next.catch(() => {});
        this.mirrorOpQueues.set(mirrorPath, settled);
        void settled.finally(() => {
            if (this.mirrorOpQueues.get(mirrorPath) === settled) {
                this.mirrorOpQueues.delete(mirrorPath);
            }
        });
        return next;
    }

    updateManifest(entries: readonly AssetManifestEntry[]): void {
        const next = new Map<string, AssetManifestEntry>();
        const nextLower = new Map<string, AssetManifestEntry>();
        for (const entry of entries) {
            try {
                const clean = normalizeSessionRelPath(entry.path);
                next.set(clean, { ...entry, path: clean });
                nextLower.set(clean.toLowerCase(), { ...entry, path: clean });
            } catch {
                // Skip unsafe paths.
            }
        }
        // Unlink mirrored files that were deleted, renamed, or replaced with a new SHA-256
        // so `mediaProtocol` immediately re-fetches updated media on next request.
        for (const [mirrorPath, relPath] of this.mirrorPathsByRel()) {
            const nextEntry = next.get(relPath);
            if (
                !nextEntry ||
                this.mirrorShaByPath.get(mirrorPath) !==
                    nextEntry.sha256.toLowerCase()
            ) {
                this.mirrorShaByPath.delete(mirrorPath);
                void this.serializeMirrorOp(mirrorPath, () =>
                    fsp.rm(mirrorPath, { force: true }).catch(() => {}),
                );
            }
        }
        this.manifestByPath = next;
        this.manifestByLowerPath = nextLower;
    }

    private mirrorPathsByRel(): Array<[string, string]> {
        const out: Array<[string, string]> = [];
        for (const mirrorPath of this.mirrorShaByPath.keys()) {
            const rel = path
                .relative(this.sessionWorkspaceDir, mirrorPath)
                .replace(/\\/g, '/');
            out.push([mirrorPath, rel]);
        }
        return out;
    }

    getEntry(relativePath: string): AssetManifestEntry | undefined {
        const cleaned = relativePath
            .replace(/\\/g, '/')
            .replace(/^\.\//, '')
            .replace(/^\/+/, '');
        return (
            this.manifestByPath.get(cleaned) ??
            this.manifestByLowerPath.get(cleaned.toLowerCase())
        );
    }

    blobPath(sha256: string): string {
        if (!/^[a-f0-9]{64}$/i.test(sha256)) {
            throw new Error(`Invalid sha256: ${sha256}`);
        }
        return path.join(this.blobsDir, sha256.toLowerCase());
    }

    hasBlob(sha256: string): boolean {
        try {
            return fs.existsSync(this.blobPath(sha256));
        } catch {
            return false;
        }
    }

    /** Create a streaming disk writer that hashes chunks incrementally and atomically renames on finish. */
    async createBlobWriter(
        sha256: string,
        maxBytes: number,
    ): Promise<AssetBlobWriter> {
        const dest = this.blobPath(sha256);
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

        const writer: AssetBlobWriter = {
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
        return writer;
    }

    /** Persist verified blob bytes directly to `<blobsDir>/<sha256>` atomically. */
    async writeBlob(sha256: string, data: Uint8Array): Promise<string> {
        const writer = await this.createBlobWriter(sha256, data.byteLength);
        try {
            await writer.writeChunk(0, data);
            const dest = await writer.finish();
            void this.evictBlobsIfNeeded();
            return dest;
        } catch (err) {
            await writer.abort();
            throw err;
        }
    }

    /** Ensure `entry.path` exists inside `sessionWorkspaceDir`, streaming on demand. */
    async ensureAsset(
        entry: AssetManifestEntry,
        streamBlob: StreamBlobToWriter,
    ): Promise<string> {
        const normalized = normalizeSessionRelPath(entry.path);
        const mirrorPath = path.join(this.sessionWorkspaceDir, normalized);
        const targetSha = entry.sha256.toLowerCase();

        if (
            this.mirrorShaByPath.get(mirrorPath) === targetSha &&
            fs.existsSync(mirrorPath)
        ) {
            return mirrorPath;
        }

        const mirrorKey = `${mirrorPath}\0${targetSha}`;
        const existingMirror = this.inFlightMirrors.get(mirrorKey);
        if (existingMirror) {
            return existingMirror;
        }

        const task = (async () => {
            let blobFile: string;
            if (this.hasBlob(targetSha)) {
                blobFile = this.blobPath(targetSha);
                const now = new Date();
                await fsp.utimes(blobFile, now, now).catch(() => {});
            } else {
                let pending = this.inFlightBlobs.get(targetSha);
                if (!pending) {
                    const maxBytes = Math.min(
                        MAX_ASSET_BYTES,
                        Math.max(entry.size, 0),
                    );
                    pending = (async () => {
                        const writer = await this.createBlobWriter(
                            targetSha,
                            maxBytes,
                        );
                        try {
                            await streamBlob(writer);
                            const dest = await writer.finish();
                            void this.evictBlobsIfNeeded();
                            return dest;
                        } catch (err) {
                            await writer.abort();
                            throw err;
                        }
                    })().finally(() => {
                        this.inFlightBlobs.delete(targetSha);
                    });
                    this.inFlightBlobs.set(targetSha, pending);
                }
                blobFile = await pending;
            }

            return this.serializeMirrorOp(mirrorPath, async () => {
                if (this.disposed) {
                    throw new Error('Session asset cache disposed');
                }
                const verifyCurrent = () => {
                    const current = this.manifestByPath.get(normalized);
                    if (
                        !current ||
                        current.sha256.toLowerCase() !== targetSha
                    ) {
                        throw new Error(
                            `Stale asset manifest entry: ${normalized}`,
                        );
                    }
                };
                verifyCurrent();

                await fsp.mkdir(path.dirname(mirrorPath), { recursive: true });
                const tmpMirror = `${mirrorPath}.${randomUUID()}.tmp`;
                try {
                    await fsp.link(blobFile, tmpMirror);
                } catch {
                    await fsp.copyFile(blobFile, tmpMirror);
                }
                try {
                    if (this.disposed) {
                        throw new Error('Session asset cache disposed');
                    }
                    verifyCurrent();
                    await fsp.rename(tmpMirror, mirrorPath);
                } catch (err) {
                    await fsp.rm(tmpMirror, { force: true }).catch(() => {});
                    throw err;
                }
                // Re-verify after async rename in case `updateManifest` or
                // `dispose` ran while `fsp.rename` was in flight.
                if (this.disposed) {
                    await fsp.rm(mirrorPath, { force: true }).catch(() => {});
                    throw new Error('Session asset cache disposed');
                }
                const latest = this.manifestByPath.get(normalized);
                if (!latest || latest.sha256.toLowerCase() !== targetSha) {
                    await fsp.rm(mirrorPath, { force: true }).catch(() => {});
                    throw new Error(
                        `Stale asset manifest entry: ${normalized}`,
                    );
                }
                this.mirrorShaByPath.set(mirrorPath, targetSha);
                return mirrorPath;
            });
        })().finally(() => {
            this.inFlightMirrors.delete(mirrorKey);
        });

        this.inFlightMirrors.set(mirrorKey, task);
        return task;
    }

    /**
     * Find every manifest asset referenced by a string/template literal in
     * `source` and materialize it into `sessionWorkspaceDir` before execution.
     */
    async ensureAssetsReferencedInSource(
        source: string,
        streamBlob: StreamBlobToWriter,
    ): Promise<void> {
        if (this.manifestByPath.size === 0) {
            return;
        }
        const literals = extractStringLiterals(source);
        const neededMap = new Map<string, AssetManifestEntry>();
        if (literals.length > 0) {
            for (const lit of literals) {
                const cleaned = lit
                    .replace(/\\/g, '/')
                    .replace(/^\.\//, '')
                    .replace(/^\/+/, '');
                const exact =
                    this.manifestByPath.get(cleaned) ??
                    this.manifestByLowerPath.get(cleaned.toLowerCase());
                if (exact) {
                    neededMap.set(exact.path, exact);
                    continue;
                }
                // Match template chunks / relative subpaths that reference a manifest entry.
                const lowerLit = cleaned.toLowerCase();
                for (const entry of this.manifestByPath.values()) {
                    const lowerEntry = entry.path.toLowerCase();
                    if (
                        lowerLit.endsWith(`/${lowerEntry}`) ||
                        lowerEntry.endsWith(`/${lowerLit}`)
                    ) {
                        neededMap.set(entry.path, entry);
                    }
                }
            }
        } else {
            const lowerSource = source.toLowerCase();
            for (const entry of this.manifestByPath.values()) {
                if (lowerSource.includes(entry.path.toLowerCase())) {
                    neededMap.set(entry.path, entry);
                }
            }
        }
        const needed = [...neededMap.values()];
        if (needed.length === 0) {
            return;
        }
        await mapConcurrent(needed, MAX_CONCURRENT_IO, async (entry) => {
            await this.ensureAsset(entry, streamBlob);
        });
    }

    /** Best-effort serialized LRU eviction (and stale `.tmp` sweep) when cached blobs exceed `maxBlobCacheBytes`. */
    evictBlobsIfNeeded(): Promise<void> {
        if (this.evictInFlight) {
            return this.evictInFlight;
        }
        this.evictInFlight = this.runEviction().finally(() => {
            this.evictInFlight = null;
        });
        return this.evictInFlight;
    }

    private async runEviction(): Promise<void> {
        try {
            const names = await fsp.readdir(this.blobsDir);
            const entries: Array<{
                filePath: string;
                mtimeMs: number;
                size: number;
            }> = [];
            let total = 0;
            const nowMs = Date.now();
            for (const name of names) {
                const filePath = path.join(this.blobsDir, name);
                if (name.endsWith('.tmp')) {
                    try {
                        const stat = await fsp.stat(filePath);
                        if (nowMs - stat.mtimeMs > 60_000) {
                            await fsp
                                .rm(filePath, { force: true })
                                .catch(() => {});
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
            if (total <= this.maxBlobCacheBytes) {
                return;
            }
            entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
            for (const entry of entries) {
                if (total <= this.maxBlobCacheBytes) {
                    break;
                }
                await fsp.rm(entry.filePath, { force: true }).catch(() => {});
                total -= entry.size;
            }
        } catch {
            // Best-effort cache eviction.
        }
    }

    cleanupSessionMirrorSync(): void {
        this.disposed = true;
        try {
            fs.rmSync(this.sessionWorkspaceDir, {
                force: true,
                recursive: true,
            });
        } catch {
            // Best-effort cleanup on process exit.
        }
    }

    async cleanupSessionMirror(): Promise<void> {
        this.disposed = true;
        this.mirrorShaByPath.clear();
        await fsp
            .rm(this.sessionWorkspaceDir, { force: true, recursive: true })
            .catch(() => {});
    }
}
