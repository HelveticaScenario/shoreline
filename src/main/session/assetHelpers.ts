import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import {
    parseShoreline,
    propertyName,
    stringLiteral,
    walkAst,
    type ShorelineNode,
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

/** String literal candidates in Shoreline source, or null when it fails to parse. */
function extractStringLiterals(source: string): string[] | null {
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
        return null;
    }
    return literals;
}

export type PreloadAssetTarget =
    | {
          kind: 'wav' | 'mediaAudio';
          /** `/...` or `builtin/...` for wav; workspace-relative POSIX path for mediaAudio. */
          path: string;
      }
    | {
          kind: 'drawing';
          /** `/...` or `builtin/...`. */
          path: string;
          /** Whether an `$svg` that may play it sets `blend`, which needs its frames' in-betweens. */
          blend: boolean;
      };

/** Whether `node` is an object that sets `blend` to anything but `false`. */
function setsBlend(node: ShorelineNode): boolean {
    return (
        node.type === 'ObjectExpression' &&
        node.properties.some(
            (prop) =>
                prop.type === 'Property' &&
                propertyName(prop) === 'blend' &&
                !(prop.value.type === 'Literal' && prop.value.value === false),
        )
    );
}

/**
 * Whether the drawing at each path is played blended. An `$svg` call whose
 * path and config are both written in it decides for its path alone. A path or
 * config kept elsewhere could meet any other, so there any `blend` in the
 * patch counts.
 */
function blendedDrawings(source: string): (drawing: string) => boolean {
    const blendByPath = new Map<string, boolean>();
    const heldElsewhere = new Set<string>();
    const readByCall = new Set<ShorelineNode>();
    let anyBlend = false;
    walkAst(parseShoreline(source).program, (node) => {
        anyBlend ||= setsBlend(node);
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'Identifier' &&
            node.callee.name === '$svg'
        ) {
            const [file, , config] = node.arguments;
            const drawing = stringLiteral(file);
            if (
                drawing !== null &&
                (!config || config.type === 'ObjectExpression')
            ) {
                readByCall.add(file);
                blendByPath.set(
                    drawing,
                    blendByPath.get(drawing) === true ||
                        (config !== undefined && setsBlend(config)),
                );
            }
        }
        const literal = stringLiteral(node);
        if (literal !== null && !readByCall.has(node)) {
            heldElsewhere.add(literal);
        }
    });
    return (drawing) =>
        blendByPath.get(drawing) === true ||
        (anyBlend && heldElsewhere.has(drawing));
}

/**
 * Extract candidate audio/drawing/video asset paths referenced by string
 * literals in `source` so they can be decoded off the main thread before
 * `node:vm` runs (avoiding the 5s VM timeout and main-thread network stalls).
 */
export function extractPreloadAssetTargets(
    source: string,
): PreloadAssetTarget[] {
    const literals = extractStringLiterals(source);
    if (!literals) {
        return [];
    }
    const isBlended = blendedDrawings(source);
    const seen = new Set<string>();
    const out: PreloadAssetTarget[] = [];
    const add = (kind: PreloadAssetTarget['kind'], targetPath: string) => {
        const key = `${kind}:${targetPath}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        out.push(
            kind === 'drawing'
                ? { blend: isBlended(targetPath), kind, path: targetPath }
                : { kind, path: targetPath },
        );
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

/** An asset path literal as a workspace-relative manifest key. */
export function cleanAssetLiteral(raw: string): string {
    return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** Manifest entries by exact path and by lower-cased path. */
export interface ManifestIndex {
    readonly byPath: ReadonlyMap<string, AssetManifestEntry>;
    readonly byLowerPath: ReadonlyMap<string, AssetManifestEntry>;
}

export function indexManifest(
    manifest: readonly AssetManifestEntry[],
): ManifestIndex {
    const byPath = new Map<string, AssetManifestEntry>();
    const byLowerPath = new Map<string, AssetManifestEntry>();
    for (const entry of manifest) {
        byPath.set(entry.path, entry);
        byLowerPath.set(entry.path.toLowerCase(), entry);
    }
    return { byLowerPath, byPath };
}

/** The manifest entry an asset path literal names exactly (case-insensitively as a fallback). */
export function lookupManifestEntry(
    index: ManifestIndex,
    raw: string,
): AssetManifestEntry | undefined {
    const cleaned = cleanAssetLiteral(raw);
    return (
        index.byPath.get(cleaned) ??
        index.byLowerPath.get(cleaned.toLowerCase())
    );
}

const FILE_EXTENSION_RE = /\.[a-z0-9]+$/i;

/**
 * Find every manifest asset entry referenced by a string/template literal in
 * `source`. A file-name literal with no exact entry matches by path suffix
 * only when a single entry ends with it. Source that fails to parse falls
 * back to substring matching.
 */
export function findReferencedManifestEntries(
    source: string,
    index: ManifestIndex,
): AssetManifestEntry[] {
    if (index.byPath.size === 0) {
        return [];
    }
    const literals = extractStringLiterals(source);
    const neededMap = new Map<string, AssetManifestEntry>();
    if (literals === null) {
        const lowerSource = source.toLowerCase();
        for (const entry of index.byPath.values()) {
            if (lowerSource.includes(entry.path.toLowerCase())) {
                neededMap.set(entry.path, entry);
            }
        }
        return [...neededMap.values()];
    }
    for (const lit of literals) {
        const exact = lookupManifestEntry(index, lit);
        if (exact) {
            neededMap.set(exact.path, exact);
            continue;
        }
        const lowerLit = cleanAssetLiteral(lit).toLowerCase();
        if (!FILE_EXTENSION_RE.test(lowerLit)) {
            continue;
        }
        let suffixMatch: AssetManifestEntry | null = null;
        let ambiguous = false;
        for (const [lowerEntry, entry] of index.byLowerPath) {
            if (
                lowerLit.endsWith(`/${lowerEntry}`) ||
                lowerEntry.endsWith(`/${lowerLit}`)
            ) {
                ambiguous = suffixMatch !== null;
                suffixMatch = entry;
                if (ambiguous) {
                    break;
                }
            }
        }
        if (suffixMatch && !ambiguous) {
            neededMap.set(suffixMatch.path, suffixMatch);
        }
    }
    return [...neededMap.values()];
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
