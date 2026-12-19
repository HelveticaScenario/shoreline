import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { normalizeSessionRelPath } from '../../shared/sessionPaths';
import type { AssetManifestEntry } from '../../shared/sessionTypes';
import {
    createAssetBlobWriter,
    evictOldBlobs,
    type AssetBlobWriter,
    type StreamBlobToWriter,
} from './assetBlobWriter';
import {
    addManifestEntries,
    createInFlightBlob,
    ensureEntriesWithProgress,
    followInFlightBlob,
    pinManifestEntries,
    progressReportingWriter,
    type InFlightBlob,
} from './guestAssetProgress';
import {
    MAX_ASSET_BYTES,
    MAX_BLOB_CACHE_BYTES,
    MAX_CONCURRENT_IO,
    cleanupStaleSessionMirrors,
    findReferencedManifestEntries,
    lookupManifestEntry,
    type ManifestIndex,
    mapConcurrent,
} from './assetHelpers';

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
    private readonly pinnedPrepareEntries = new Map<
        string,
        AssetManifestEntry
    >();
    private readonly mirrorShaByPath = new Map<string, string>();
    private readonly inFlightBlobs = new Map<string, InFlightBlob>();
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
        addManifestEntries(next, nextLower, entries);
        for (const [clean, pinned] of this.pinnedPrepareEntries) {
            if (!next.has(clean)) {
                next.set(clean, pinned);
                nextLower.set(clean.toLowerCase(), pinned);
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
        return lookupManifestEntry(this.manifestIndex(), relativePath);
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

    createBlobWriter(
        sha256: string,
        maxBytes: number,
    ): Promise<AssetBlobWriter> {
        return createAssetBlobWriter(this.blobPath(sha256), sha256, maxBytes);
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
        onChunkBytes?: (delta: number) => void,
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
            const inflight = this.inFlightBlobs.get(targetSha);
            if (onChunkBytes && inflight) {
                followInFlightBlob(inflight, onChunkBytes, existingMirror);
            }
            return existingMirror;
        }

        const task = (async () => {
            const blobFile = await this.ensureBlob(
                entry,
                targetSha,
                streamBlob,
                onChunkBytes,
            );
            return this.materializeMirror(
                normalized,
                mirrorPath,
                targetSha,
                blobFile,
            );
        })().finally(() => {
            this.inFlightMirrors.delete(mirrorKey);
        });

        this.inFlightMirrors.set(mirrorKey, task);
        return task;
    }

    private async ensureBlob(
        entry: AssetManifestEntry,
        targetSha: string,
        streamBlob: StreamBlobToWriter,
        onChunkBytes?: (delta: number) => void,
    ): Promise<string> {
        if (this.hasBlob(targetSha)) {
            const blobFile = this.blobPath(targetSha);
            const now = new Date();
            await fsp.utimes(blobFile, now, now).catch(() => {});
            return blobFile;
        }
        let inflight = this.inFlightBlobs.get(targetSha);
        if (!inflight) {
            const maxBytes = Math.min(MAX_ASSET_BYTES, Math.max(entry.size, 0));
            const record = createInFlightBlob();
            record.promise = (async () => {
                const writer = await this.createBlobWriter(targetSha, maxBytes);
                try {
                    await streamBlob(progressReportingWriter(writer, record));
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
            this.inFlightBlobs.set(targetSha, record);
            inflight = record;
        }
        if (onChunkBytes) {
            followInFlightBlob(inflight, onChunkBytes, inflight.promise);
        }
        return inflight.promise;
    }

    private materializeMirror(
        normalized: string,
        mirrorPath: string,
        targetSha: string,
        blobFile: string,
    ): Promise<string> {
        return this.serializeMirrorOp(mirrorPath, async () => {
            if (this.disposed) {
                throw new Error('Session asset cache disposed');
            }
            const verifyCurrent = () => {
                const current = this.manifestByPath.get(normalized);
                if (!current || current.sha256.toLowerCase() !== targetSha) {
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
            if (this.disposed) {
                await fsp.rm(mirrorPath, { force: true }).catch(() => {});
                throw new Error('Session asset cache disposed');
            }
            const latest = this.manifestByPath.get(normalized);
            if (!latest || latest.sha256.toLowerCase() !== targetSha) {
                await fsp.rm(mirrorPath, { force: true }).catch(() => {});
                throw new Error(`Stale asset manifest entry: ${normalized}`);
            }
            this.mirrorShaByPath.set(mirrorPath, targetSha);
            return mirrorPath;
        });
    }

    /** Return manifest assets referenced by string/template literals in `source`. */
    findReferencedEntries(source: string): AssetManifestEntry[] {
        return findReferencedManifestEntries(source, this.manifestIndex());
    }

    private manifestIndex(): ManifestIndex {
        return {
            byLowerPath: this.manifestByLowerPath,
            byPath: this.manifestByPath,
        };
    }

    /**
     * Find every manifest asset referenced by a string/template literal in
     * `source` and materialize it into `sessionWorkspaceDir` before execution.
     */
    async ensureAssetsReferencedInSource(
        source: string,
        streamBlob: StreamBlobToWriter,
    ): Promise<void> {
        const needed = this.findReferencedEntries(source);
        if (needed.length === 0) {
            return;
        }
        await mapConcurrent(needed, MAX_CONCURRENT_IO, async (entry) => {
            await this.ensureAsset(entry, streamBlob);
        });
    }

    /**
     * Ensure an explicit list of manifest assets is cached and mirrored,
     * reporting byte-level progress across both already-cached and streamed files.
     */
    async ensureAssetsWithProgress(
        entries: readonly AssetManifestEntry[],
        streamBlob: (
            writer: AssetBlobWriter,
            onChunkBytes: (bytes: number) => void,
            signal?: AbortSignal,
        ) => Promise<void>,
        onProgress?: (bytesDone: number, bytesTotal: number) => void,
        signal?: AbortSignal,
    ): Promise<{ bytesDone: number; bytesTotal: number; error?: string }> {
        addManifestEntries(
            this.manifestByPath,
            this.manifestByLowerPath,
            entries,
        );
        const unpin = pinManifestEntries(this.pinnedPrepareEntries, entries);
        try {
            return await ensureEntriesWithProgress(
                entries,
                (entry, onDelta) =>
                    this.ensureAsset(
                        entry,
                        (writer) => streamBlob(writer, () => {}, signal),
                        onDelta,
                    ),
                onProgress,
                signal,
            );
        } finally {
            unpin();
        }
    }

    /** Best-effort serialized LRU eviction (and stale `.tmp` sweep) when cached blobs exceed `maxBlobCacheBytes`. */
    evictBlobsIfNeeded(): Promise<void> {
        if (this.evictInFlight) {
            return this.evictInFlight;
        }
        this.evictInFlight = evictOldBlobs(
            this.blobsDir,
            this.maxBlobCacheBytes,
        ).finally(() => {
            this.evictInFlight = null;
        });
        return this.evictInFlight;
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
