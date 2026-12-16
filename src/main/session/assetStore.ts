import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { AssetManifestEntry } from '../../shared/sessionTypes';

/** Size of each binary chunk streamed over Hyperswarm (64 KiB). */
export const ASSET_CHUNK_SIZE = 64 * 1024;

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

/**
 * Host-side content-addressed asset indexer.
 * Caches SHA-256 hashes by `(mtimeMs, size)` so workspace rescans are fast,
 * and serves chunked reads by `sha256` for on-demand guest streaming.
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

        for (const item of files) {
            const absPath = path.join(this.workspaceRoot, item.path);
            let stat: fs.Stats;
            try {
                stat = await fsp.stat(absPath);
            } catch {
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

/**
 * Guest-side SHA-256 content-addressed blob cache and virtual workspace mirror.
 *
 * Blobs live permanently under `<cacheRoot>/blobs/<sha256>` across sessions;
 * each session mirrors referenced workspace paths under
 * `<cacheRoot>/sessions/<sessionId>/<relativePath>` via hardlink (falling back
 * to copy) so Rust `set_wav_workspace`, `load_wav`, `load_syx`, `load_drawing`,
 * and `mediaProtocol` resolve `/path/to/asset` without any patch rewriting.
 */
export class GuestAssetCache {
    readonly blobsDir: string;
    readonly sessionWorkspaceDir: string;
    private manifestByPath = new Map<string, AssetManifestEntry>();
    private readonly inFlight = new Map<string, Promise<string>>();

    constructor(cacheRoot: string, sessionId: string) {
        this.blobsDir = path.join(cacheRoot, 'blobs');
        this.sessionWorkspaceDir = path.join(cacheRoot, 'sessions', sessionId);
        fs.mkdirSync(this.blobsDir, { recursive: true });
        fs.mkdirSync(this.sessionWorkspaceDir, { recursive: true });
    }

    updateManifest(entries: readonly AssetManifestEntry[]): void {
        const next = new Map<string, AssetManifestEntry>();
        for (const entry of entries) {
            next.set(entry.path, entry);
        }
        this.manifestByPath = next;
    }

    getEntry(relativePath: string): AssetManifestEntry | undefined {
        const cleaned = relativePath.replace(/^\/+/, '').replace(/\\/g, '/');
        return this.manifestByPath.get(cleaned);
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
        const actual = createHash('sha256').update(data).digest('hex');
        if (actual !== sha256.toLowerCase()) {
            throw new Error(
                `Asset hash mismatch: expected ${sha256}, got ${actual}`,
            );
        }
        const dest = this.blobPath(sha256);
        if (!fs.existsSync(dest)) {
            const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
            await fsp.writeFile(tmp, data);
            try {
                await fsp.rename(tmp, dest);
            } catch {
                await fsp.rm(tmp, { force: true });
            }
        }
        return dest;
    }

    /** Ensure `entry.path` exists inside `sessionWorkspaceDir`, fetching on demand. */
    async ensureAsset(
        entry: AssetManifestEntry,
        fetchBlob: (sha256: string) => Promise<Uint8Array>,
    ): Promise<string> {
        const normalized = path.posix.normalize(entry.path);
        if (normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
            throw new Error(`Unsafe asset path: ${entry.path}`);
        }
        let blobFile: string;
        if (this.hasBlob(entry.sha256)) {
            blobFile = this.blobPath(entry.sha256);
        } else {
            let pending = this.inFlight.get(entry.sha256);
            if (!pending) {
                pending = fetchBlob(entry.sha256)
                    .then((bytes) => this.writeBlob(entry.sha256, bytes))
                    .finally(() => {
                        this.inFlight.delete(entry.sha256);
                    });
                this.inFlight.set(entry.sha256, pending);
            }
            blobFile = await pending;
        }

        const mirrorPath = path.join(this.sessionWorkspaceDir, normalized);
        await fsp.mkdir(path.dirname(mirrorPath), { recursive: true });
        try {
            await fsp.rm(mirrorPath, { force: true });
            await fsp.link(blobFile, mirrorPath);
        } catch {
            await fsp.copyFile(blobFile, mirrorPath);
        }
        return mirrorPath;
    }

    /**
     * Find every manifest asset whose path appears in `source` and ensure it is
     * cached and materialized into `sessionWorkspaceDir` before patch execution.
     */
    async ensureAssetsReferencedInSource(
        source: string,
        fetchBlob: (sha256: string) => Promise<Uint8Array>,
    ): Promise<void> {
        const needed: AssetManifestEntry[] = [];
        for (const entry of this.manifestByPath.values()) {
            if (
                source.includes(entry.path) ||
                source.includes(`/${entry.path}`)
            ) {
                needed.push(entry);
            }
        }
        if (needed.length === 0) {
            return;
        }
        await Promise.all(
            needed.map((entry) => this.ensureAsset(entry, fetchBlob)),
        );
    }

    async cleanupSessionMirror(): Promise<void> {
        await fsp
            .rm(this.sessionWorkspaceDir, { force: true, recursive: true })
            .catch(() => {});
    }
}
