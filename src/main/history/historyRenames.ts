import fs from 'node:fs';
import path from 'node:path';
import { compareStamps } from '../../shared/historyOrder';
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

/**
 * The path each history of a workspace names last. Records may be noted in
 * any order, any number of times.
 */
export class HistoryContents {
    /** Each history's newest path record, by history id; null while it has none. */
    private readonly named = new Map<string, PathRecord | null>();
    /** Each history file's stamp when `scan` last read it, by history id. */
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
            const historyId = name.slice(0, -'.jsonl'.length);
            const file = historyFilePath(this.shorelineDir, historyId);
            if (sameStamp(await statOf(file), this.scanned.get(historyId))) {
                continue;
            }
            const { known, records } = await readHistoryFile(file);
            for (const record of records) {
                this.note(historyId, record);
            }
            if (known) {
                this.scanned.set(historyId, known);
            }
        }
    }

    note(historyId: string, record: HistoryRecord): void {
        const held = this.named.get(historyId) ?? null;
        this.named.set(
            historyId,
            record.t === 'path' && (!held || compareStamps(record, held) > 0)
                ? record
                : held,
        );
    }

    /**
     * A record naming `rel` as history `historyId`'s path, stamped after the
     * path it names now and after every other history naming `rel`, so it
     * wins even when they fall in one millisecond. `copyOf` is the id the
     * file's header holds when that history is of another file.
     */
    pathRecord(historyId: string, rel: string, copyOf?: string): PathRecord {
        const last = this.named.get(historyId) ?? null;
        const original = copyOf ?? last?.copyOf;
        const record: PathRecord = {
            id: newId(),
            path: rel,
            t: 'path',
            ts: stampAfter(Date.now(), last, this.at(rel)),
            ...(original === undefined ? {} : { copyOf: original }),
        };
        this.note(historyId, record);
        return record;
    }

    /** The history of each path: of those whose path it is, the one that named it last. */
    byPath(): Map<string, PathRecord & { historyId: string }> {
        const newest = new Map<string, PathRecord & { historyId: string }>();
        for (const [historyId, record] of this.named) {
            const held = record && newest.get(record.path);
            if (record && (!held || compareStamps(record, held) > 0)) {
                newest.set(record.path, { ...record, historyId });
            }
        }
        return newest;
    }

    /** The history that names `rel` last, or null when none does. */
    at(rel: string): (PathRecord & { historyId: string }) | null {
        return this.byPath().get(rel) ?? null;
    }

    /** Whether history `historyId` has any record. */
    has(historyId: string): boolean {
        return this.named.has(historyId);
    }

    /** The path history `historyId` names last, or null when it names none. */
    pathOf(historyId: string): string | null {
        return this.named.get(historyId)?.path ?? null;
    }
}
