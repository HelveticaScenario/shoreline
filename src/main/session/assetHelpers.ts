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
