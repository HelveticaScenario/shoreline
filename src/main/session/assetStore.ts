import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { AssetManifestEntry } from '../../shared/sessionTypes';

/** Size of each binary chunk streamed over Hyperswarm (64 KiB). */
export const ASSET_CHUNK_SIZE = 64 * 1024;

/** Maximum single asset download size (256 MiB). */
export const MAX_ASSET_BYTES = 256 * 1024 * 1024;

/** Max concurrent on-demand asset downloads per guest. */
const MAX_CONCURRENT_DOWNLOADS = 4;

interface StatCacheEntry {
    mtimeMs: number;
    size: number;
    sha256: string;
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

function normalizeSafeRelPath(relPath: string): string {
    const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const normalized = path.posix.normalize(posix);
    if (
        !normalized ||
        normalized === '.' ||
        normalized.startsWith('..') ||
        path.posix.isAbsolute(normalized) ||
        /^[a-zA-Z]:/.test(normalized)
    ) {
        throw new Error(`Unsafe asset path: ${relPath}`);
    }
    return normalized;
}

/**
 * Host-side content-addressed asset indexer.
 * Caches SHA-256 hashes by `(mtimeMs, size)` so workspace rescans are fast,
 * prunes deleted paths, and serves chunked reads by `sha256` for on-demand streaming.
 */
export class HostAssetStore {
    private readonly statCache = new Map<string, StatCacheEntry>();
    private readonly hashToAbsPath = new Map<string, string>();
    private manifest: AssetManifestEntry[] = [];

    constructor(private readonly workspaceRoot: string) {}

    async rebuildManifest(
        tree: readonly FileTreeEntry[],
    ): Promise<AssetManifestEntry[]> {
        const files: Array<{ path: string; kind: AssetManifestEntry['kind'] }> =
            [];
        collectAssetFiles(tree, files);

        const nextManifest: AssetManifestEntry[] = [];
        const nextHashMap = new Map<string, string>();
        const livePaths = new Set<string>();
        for (const item of files) {
            livePaths.add(item.path);
        }

        const HASH_CONCURRENCY = 4;
        let nextIndex = 0;
        const worker = async () => {
            while (nextIndex < files.length) {
                const item = files[nextIndex++];
                const absPath = path.join(this.workspaceRoot, item.path);
                let stat: fs.Stats;
                try {
                    stat = await fsp.stat(absPath);
                } catch {
                    continue;
                }
                if (stat.size > MAX_ASSET_BYTES) {
                    continue;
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
                    sha256 = await sha256File(absPath);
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
            }
        };
        const workers: Promise<void>[] = [];
        for (let i = 0; i < Math.min(HASH_CONCURRENCY, files.length); i++) {
            workers.push(worker());
        }
        await Promise.all(workers);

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
        return nextManifest;
    }

    getManifest(): AssetManifestEntry[] {
        return this.manifest;
    }

    resolvePathByHash(sha256: string): string | null {
        return this.hashToAbsPath.get(sha256) ?? null;
    }

    async *readChunks(
        sha256: string,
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

/** Sweep orphaned `<cacheRoot>/sessions/*` directories left by prior crashes. */
export function cleanupStaleSessionMirrors(
    cacheRoot: string,
    keepSessionId?: string,
): void {
    const sessionsDir = path.join(cacheRoot, 'sessions');
    try {
        if (!fs.existsSync(sessionsDir)) {
            return;
        }
        for (const entry of fs.readdirSync(sessionsDir)) {
            if (entry === keepSessionId) {
                continue;
            }
            fs.rmSync(path.join(sessionsDir, entry), {
                force: true,
                recursive: true,
            });
        }
    } catch {
        // Best-effort cleanup of stale session temp mirrors.
    }
}

/**
 * Guest-side SHA-256 content-addressed blob cache and virtual workspace mirror.
 *
 * Blobs live under `<cacheRoot>/blobs/<sha256>` across sessions; each session
 * mirrors referenced workspace paths under
 * `<cacheRoot>/sessions/<sessionId>/<relativePath>` via hardlink (falling back
 * to copy) so Rust `set_wav_workspace`, `load_wav`, `load_syx`, `load_drawing`,
 * and `mediaProtocol` resolve `/path/to/asset` without any patch rewriting.
 */
export class GuestAssetCache {
    readonly blobsDir: string;
    readonly sessionWorkspaceDir: string;
    private manifestByPath = new Map<string, AssetManifestEntry>();
    private manifestByLowerPath = new Map<string, AssetManifestEntry>();
    private readonly inFlightBlobs = new Map<string, Promise<string>>();
    private readonly inFlightMirrors = new Map<string, Promise<string>>();

    constructor(cacheRoot: string, sessionId: string) {
        this.blobsDir = path.join(cacheRoot, 'blobs');
        this.sessionWorkspaceDir = path.join(cacheRoot, 'sessions', sessionId);
        fs.mkdirSync(this.blobsDir, { recursive: true });
        fs.mkdirSync(this.sessionWorkspaceDir, { recursive: true });
        cleanupStaleSessionMirrors(cacheRoot, sessionId);
    }

    updateManifest(entries: readonly AssetManifestEntry[]): void {
        const next = new Map<string, AssetManifestEntry>();
        const nextLower = new Map<string, AssetManifestEntry>();
        for (const entry of entries) {
            const clean = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
            next.set(clean, { ...entry, path: clean });
            nextLower.set(clean.toLowerCase(), { ...entry, path: clean });
        }
        this.manifestByPath = next;
        this.manifestByLowerPath = nextLower;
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

    /** Persist verified blob bytes to `<blobsDir>/<sha256>` atomically. */
    async writeBlob(sha256: string, data: Uint8Array): Promise<string> {
        if (data.byteLength > MAX_ASSET_BYTES) {
            throw new Error(`Asset exceeds ${MAX_ASSET_BYTES} bytes`);
        }
        const actual = createHash('sha256').update(data).digest('hex');
        if (actual !== sha256.toLowerCase()) {
            throw new Error(
                `Asset hash mismatch: expected ${sha256}, got ${actual}`,
            );
        }
        const dest = this.blobPath(sha256);
        if (!fs.existsSync(dest)) {
            const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
            await fsp.writeFile(tmp, data);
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
    }

    /** Ensure `entry.path` exists inside `sessionWorkspaceDir`, fetching on demand. */
    async ensureAsset(
        entry: AssetManifestEntry,
        fetchBlob: (sha256: string, maxBytes: number) => Promise<Uint8Array>,
    ): Promise<string> {
        const normalized = normalizeSafeRelPath(entry.path);
        const mirrorPath = path.join(this.sessionWorkspaceDir, normalized);
        const existingMirror = this.inFlightMirrors.get(mirrorPath);
        if (existingMirror) {
            return existingMirror;
        }

        const task = (async () => {
            let blobFile: string;
            if (this.hasBlob(entry.sha256)) {
                blobFile = this.blobPath(entry.sha256);
            } else {
                let pending = this.inFlightBlobs.get(entry.sha256);
                if (!pending) {
                    const maxBytes = Math.min(
                        MAX_ASSET_BYTES,
                        Math.max(entry.size, 0),
                    );
                    pending = fetchBlob(entry.sha256, maxBytes)
                        .then((bytes) => this.writeBlob(entry.sha256, bytes))
                        .finally(() => {
                            this.inFlightBlobs.delete(entry.sha256);
                        });
                    this.inFlightBlobs.set(entry.sha256, pending);
                }
                blobFile = await pending;
            }

            await fsp.mkdir(path.dirname(mirrorPath), { recursive: true });
            const tmpMirror = `${mirrorPath}.${randomUUID()}.tmp`;
            try {
                await fsp.link(blobFile, tmpMirror);
            } catch {
                await fsp.copyFile(blobFile, tmpMirror);
            }
            try {
                await fsp.rename(tmpMirror, mirrorPath);
            } catch (err) {
                await fsp.rm(tmpMirror, { force: true }).catch(() => {});
                throw err;
            }
            return mirrorPath;
        })().finally(() => {
            this.inFlightMirrors.delete(mirrorPath);
        });

        this.inFlightMirrors.set(mirrorPath, task);
        return task;
    }

    /**
     * Find every manifest asset whose path appears in `source` and ensure it is
     * cached and materialized into `sessionWorkspaceDir` before patch execution,
     * with bounded download concurrency.
     */
    async ensureAssetsReferencedInSource(
        source: string,
        fetchBlob: (sha256: string, maxBytes: number) => Promise<Uint8Array>,
    ): Promise<void> {
        const lowerSource = source.toLowerCase();
        const needed: AssetManifestEntry[] = [];
        for (const entry of this.manifestByPath.values()) {
            const lowerPath = entry.path.toLowerCase();
            if (lowerSource.includes(lowerPath)) {
                needed.push(entry);
            }
        }
        if (needed.length === 0) {
            return;
        }
        let cursor = 0;
        const worker = async () => {
            while (cursor < needed.length) {
                const entry = needed[cursor++];
                await this.ensureAsset(entry, fetchBlob);
            }
        };
        const workers = Array.from(
            { length: Math.min(MAX_CONCURRENT_DOWNLOADS, needed.length) },
            worker,
        );
        await Promise.all(workers);
    }

    cleanupSessionMirrorSync(): void {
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
        await fsp
            .rm(this.sessionWorkspaceDir, { force: true, recursive: true })
            .catch(() => {});
    }
}
