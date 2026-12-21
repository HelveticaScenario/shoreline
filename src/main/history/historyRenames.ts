import { createHash } from 'node:crypto';
import path from 'node:path';
import { compareStamps } from '../../shared/historyOrder';
import { DEFAULT_PATCH } from '../../shared/defaultPatch';
import { newId, type HistoryRecord, type PathRecord } from './historyRecords';

/** The hash a patch file's text is matched by. */
export function contentHashOf(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

/**
 * `rel` once the file or folder `from` moved to `to`, or null when the move
 * leaves it where it is. Paths are workspace-relative and `/`-separated.
 */
export function movedPath(
    rel: string,
    from: string,
    to: string,
): string | null {
    if (rel === from) {
        return to;
    }
    return rel.startsWith(`${from}/`) ? to + rel.slice(from.length) : null;
}

/** Absolute `file` once the file or folder `from` moved to `to`, or null when the move leaves it. */
export function movedFile(
    file: string,
    from: string,
    to: string,
): string | null {
    const rel = path.relative(from, file);
    if (rel === '') {
        return to;
    }
    return path.isAbsolute(rel) || rel.split(path.sep)[0] === '..'
        ? null
        : path.join(to, rel);
}

interface Known {
    path?: PathRecord;
    /** The newest save that is a disk save, not kept unsaved edits. */
    save?: { id: string; ts: number; src: string };
    rootSrc?: string;
    /** The hash of the file's last text, worked out when first matched. */
    hash?: string;
}

/**
 * What each history of a workspace says about its patch file: the path it
 * names last, and the text the file held when last written, its newest
 * save's (its root's while it has none). Records may be noted in any order,
 * any number of times.
 */
export class HistoryContents {
    private readonly byRoot = new Map<string, Known>();

    note(rootId: string, record: HistoryRecord): void {
        let known = this.byRoot.get(rootId);
        if (!known) {
            known = {};
            this.byRoot.set(rootId, known);
        }
        if (record.t === 'path') {
            if (!known.path || compareStamps(record, known.path) > 0) {
                known.path = record;
            }
        } else if (record.t === 's' && !record.stash) {
            if (!known.save || compareStamps(record, known.save) > 0) {
                const { id, src, ts } = record;
                known.save = { id, src, ts };
                known.hash = undefined;
            }
        } else if (record.t === 'u' && record.id === rootId) {
            known.rootSrc = record.src;
            known.hash = undefined;
        }
    }

    /**
     * A record naming `rel` as history `rootId`'s path, stamped after the
     * path it names now and after every other history naming `rel`, so it
     * wins even when they fall in one millisecond.
     */
    pathRecord(rootId: string, rel: string): PathRecord {
        let last = this.byRoot.get(rootId)?.path?.ts ?? -Infinity;
        for (const { path: named } of this.byRoot.values()) {
            if (named?.path === rel) {
                last = Math.max(last, named.ts);
            }
        }
        const record: PathRecord = {
            id: newId(),
            path: rel,
            t: 'path',
            ts: Math.max(Date.now(), last + 1),
        };
        this.note(rootId, record);
        return record;
    }

    /** The path history `rootId` names last, or null when it names none. */
    pathOf(rootId: string): string | null {
        return this.byRoot.get(rootId)?.path?.path ?? null;
    }

    /** The histories whose file last held text hashing to `hash`, newest save first. */
    matching(hash: string): string[] {
        return [...this.byRoot]
            .filter(([, known]) => hashOf(known) === hash)
            .sort(([, a], [, b]) => (b.save?.ts ?? 0) - (a.save?.ts ?? 0))
            .map(([rootId]) => rootId);
    }
}

function hashOf(known: Known): string | undefined {
    const text = known.save?.src ?? known.rootSrc;
    if (known.hash === undefined && text !== undefined) {
        known.hash = contentHashOf(text);
    }
    return known.hash;
}

/**
 * Whether `text` says too little to tell one patch from another: blank, or
 * the patch a new buffer starts with, which many files begin as.
 */
function isGenericText(text: string): boolean {
    return (
        text.trim() === '' ||
        text.replace(/"/g, "'") === DEFAULT_PATCH.replace(/"/g, "'")
    );
}

/**
 * The history a file holding `text` was renamed from outside the app: the
 * newest whose file last held that text and whose path names no file. When a
 * history with that text still has its file, the new file is a copy, which
 * adopts nothing; so is a file holding generic text.
 */
export async function findRenamed(
    contents: HistoryContents,
    text: string,
    exists: (rel: string) => Promise<boolean>,
): Promise<string | null> {
    if (isGenericText(text)) {
        return null;
    }
    let orphan: string | null = null;
    for (const rootId of contents.matching(contentHashOf(text))) {
        const at = contents.pathOf(rootId);
        if (at === null) {
            continue;
        }
        if (await exists(at)) {
            return null;
        }
        orphan ??= rootId;
    }
    return orphan;
}
