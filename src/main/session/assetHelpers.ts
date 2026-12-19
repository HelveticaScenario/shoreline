import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import {
    dialectForPath,
    parseShoreline,
    stringLiteral,
    walkAst,
} from '@shoreline/lang';
import { assetKind } from '../../shared/assetFiles';
import { BUILTIN_PREFIX } from '../../shared/builtinAssets';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { AssetManifestEntry } from '../../shared/sessionTypes';

/** Size of each binary chunk streamed over Hyperswarm (256 KiB). */
export const ASSET_CHUNK_SIZE = 256 * 1024;

/** Maximum single asset download size (2 GiB). */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;

/** Maximum total size of cached content-addressed blobs before LRU eviction (8 GiB). */
export const MAX_BLOB_CACHE_BYTES = 8 * 1024 * 1024 * 1024;

/** Max concurrent hashing / on-demand asset downloads. */
export const MAX_CONCURRENT_IO = 4;

/** Run an async mapper over `items` with at most `limit` in flight at once. */
export async function mapConcurrent<T>(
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

export async function sha256File(absPath: string): Promise<string> {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(absPath);
    for await (const chunk of stream) {
        hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
}

export function collectAssetFiles(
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
export function extractStringLiterals(
    source: string,
    filePath?: string,
): string[] {
    const literals: string[] = [];
    try {
        const parsed = parseShoreline(source, {
            dialect: dialectForPath(filePath),
        });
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

export interface PreloadAssetTarget {
    kind: 'wav' | 'drawing' | 'mediaAudio';
    /** `/...` or `builtin/...` for wav/drawing; workspace-relative POSIX path for mediaAudio. */
    path: string;
}

/**
 * Extract candidate audio/drawing/video asset paths referenced by string
 * literals in `source` so they can be decoded off the main thread before
 * `node:vm` runs (avoiding the 5s VM timeout and main-thread network stalls).
 */
export function extractPreloadAssetTargets(
    source: string,
    filePath?: string,
): PreloadAssetTarget[] {
    const literals = extractStringLiterals(source, filePath);
    const seen = new Set<string>();
    const out: PreloadAssetTarget[] = [];
    const add = (kind: PreloadAssetTarget['kind'], targetPath: string) => {
        const key = `${kind}:${targetPath}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        out.push({ kind, path: targetPath });
    };

    for (const raw of literals) {
        if (raw.includes('\\')) {
            continue;
        }
        if (raw.startsWith(BUILTIN_PREFIX)) {
            const kind = assetKind(raw);
            if (kind === 'wav' || kind === 'drawing') {
                add(kind, raw);
            }
            continue;
        }
        if (!raw.startsWith('/')) {
            continue;
        }
        const rel = raw.slice(1);
        const segments = rel.split('/');
        if (segments.some((s) => s === '' || s === '.' || s === '..')) {
            continue;
        }
        const kind = assetKind(raw);
        if (kind === 'wav' || kind === 'drawing') {
            add(kind, raw);
        } else if (kind === 'video') {
            add('mediaAudio', rel);
        }
    }
    return out;
}

/**
 * Find every manifest asset entry referenced by a string/template literal in
 * `source` (falling back to substring match if parsing fails).
 */
export function findReferencedManifestEntries(
    source: string,
    manifestByPath: ReadonlyMap<string, AssetManifestEntry>,
    manifestByLowerPath: ReadonlyMap<string, AssetManifestEntry>,
    filePath?: string,
): AssetManifestEntry[] {
    if (manifestByPath.size === 0) {
        return [];
    }
    const literals = extractStringLiterals(source, filePath);
    const neededMap = new Map<string, AssetManifestEntry>();
    if (literals.length > 0) {
        for (const lit of literals) {
            const cleaned = lit
                .replace(/\\/g, '/')
                .replace(/^\.\//, '')
                .replace(/^\/+/, '');
            const exact =
                manifestByPath.get(cleaned) ??
                manifestByLowerPath.get(cleaned.toLowerCase());
            if (exact) {
                neededMap.set(exact.path, exact);
                continue;
            }
            const lowerLit = cleaned.toLowerCase();
            for (const entry of manifestByPath.values()) {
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
        for (const entry of manifestByPath.values()) {
            if (lowerSource.includes(entry.path.toLowerCase())) {
                neededMap.set(entry.path, entry);
            }
        }
    }
    return [...neededMap.values()];
}

/** Convenience wrapper over an array manifest (e.g. on the Host). */
export function findReferencedManifestEntriesFromList(
    source: string,
    manifest: readonly AssetManifestEntry[],
    filePath?: string,
): AssetManifestEntry[] {
    if (manifest.length === 0) {
        return [];
    }
    const byPath = new Map<string, AssetManifestEntry>();
    const byLower = new Map<string, AssetManifestEntry>();
    for (const entry of manifest) {
        byPath.set(entry.path, entry);
        byLower.set(entry.path.toLowerCase(), entry);
    }
    return findReferencedManifestEntries(source, byPath, byLower, filePath);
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
