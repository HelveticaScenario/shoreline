import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareStamps } from '../../shared/historyOrder';
import { DEFAULT_PATCH } from '../../shared/defaultPatch';
import {
    readHistoryFile,
    sameStamp,
    statOf,
    type FileStamp,
} from './historyFiles';
import {
    newId,
    stampAfter,
    type HistoryRecord,
    type PathRecord,
} from './historyRecords';
import { historyFilePath } from './historyWriter';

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
    /** Each history file's stamp when `scan` last read it, by root id. */
    private readonly scanned = new Map<string, FileStamp>();

    constructor(private readonly shorelineDir: string) {}

    /** Notes what every history file new or changed since the last scan holds. */
    async scan(): Promise<void> {
        let names: string[];
        try {
            names = await fs.promises.readdir(
                path.join(this.shorelineDir, 'history'),
            );
        } catch {
            return;
        }
        for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
            const rootId = name.slice(0, -'.jsonl'.length);
            const file = historyFilePath(this.shorelineDir, rootId);
            if (sameStamp(await statOf(file), this.scanned.get(rootId))) {
                continue;
            }
            const { known, records } = await readHistoryFile(file);
            for (const record of records) {
                this.note(rootId, record);
            }
            if (known) {
                this.scanned.set(rootId, known);
            }
        }
    }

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
        const last = this.byRoot.get(rootId)?.path ?? null;
        const record: PathRecord = {
            id: newId(),
            path: rel,
            t: 'path',
            ts: stampAfter(
                Date.now(),
                last,
                this.byPath().get(rel)?.record ?? null,
            ),
        };
        this.note(rootId, record);
        return record;
    }

    /** The history of each path: of those whose path it is, the one that named it last. */
    byPath(): Map<string, { rootId: string; record: PathRecord }> {
        const newest = new Map<
            string,
            { rootId: string; record: PathRecord }
        >();
        for (const [rootId, { path: record }] of this.byRoot) {
            const held = record && newest.get(record.path);
            if (record && (!held || compareStamps(record, held.record) > 0)) {
                newest.set(record.path, { record, rootId });
            }
        }
        return newest;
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
