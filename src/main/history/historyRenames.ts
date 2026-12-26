import fs from 'node:fs';
import path from 'node:path';
import { compareStamps } from '../../shared/historyOrder';
import {
    isMissing,
    readHistoryFile,
    stampAfterAppend,
    type FileAppend,
    type FileStamp,
} from './historyFiles';
import {
    newId,
    PATH_RECORD_MARK,
    stampAfter,
    type HistoryRecord,
    type PathRecord,
} from './historyRecords';
import { historyFilePath } from './historyWriter';

/**
 * `file` once the file or folder at absolute path `from` moved to `to`, or
 * null when the move leaves it, as every move does an untitled buffer's id.
 */
export function movedFile(
    file: string,
    from: string,
    to: string,
): string | null {
    if (!path.isAbsolute(file)) {
        return null;
    }
    const rel = path.relative(from, file);
    if (rel === '') {
        return to;
    }
    return path.isAbsolute(rel) || rel.split(path.sep)[0] === '..'
        ? null
        : path.join(to, rel);
}

/** Where history `historyId` says its patch is. */
export type NamedPath = PathRecord & { historyId: string };

/**
 * The path each history of a workspace names last. Records may be noted in
 * any order, any number of times.
 */
export class HistoryContents {
    /** Each history's newest path record, by history id; null while it has none. */
    private readonly named = new Map<string, PathRecord | null>();
    /** The stamp up to which each history file has been read for its paths, by history id. */
    private readonly scanned = new Map<string, FileStamp | null>();

    constructor(private readonly shorelineDir: string) {}

    /**
     * Notes what every history file new or changed since the last scan holds,
     * and of one that cannot be read, that it is there. Rejects when the
     * folder cannot be listed.
     */
    async scan(): Promise<void> {
        let names: string[];
        try {
            names = await fs.promises.readdir(
                path.join(this.shorelineDir, 'history'),
            );
        } catch (error) {
            if (isMissing(error)) {
                return;
            }
            throw error;
        }
        for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
            const historyId = name.slice(0, -'.jsonl'.length);
            const file = historyFilePath(this.shorelineDir, historyId);
            try {
                const read = await readHistoryFile(file, {
                    holding: PATH_RECORD_MARK,
                    since: this.scanned.get(historyId) ?? null,
                });
                if (read) {
                    this.scanned.set(historyId, read.stamp);
                    this.noteAll(historyId, read.records);
                }
            } catch {
                this.noteAll(historyId, []);
            }
        }
    }

    /** Notes an append to `historyId`'s file whose records are noted already. */
    appended(historyId: string, append: FileAppend): void {
        this.scanned.set(
            historyId,
            stampAfterAppend(this.scanned.get(historyId) ?? null, append),
        );
    }

    /** Drops history `historyId`, whose file is gone. */
    forget(historyId: string): void {
        this.named.delete(historyId);
        this.scanned.delete(historyId);
    }

    /** Notes that history `historyId` holds `records`, if any. */
    noteAll(historyId: string, records: readonly HistoryRecord[]): void {
        this.named.set(historyId, this.named.get(historyId) ?? null);
        for (const record of records) {
            this.note(historyId, record);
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

    /** The newest path record of each history that has one. */
    paths(): NamedPath[] {
        return [...this.named].flatMap(([historyId, record]) =>
            record ? [{ ...record, historyId }] : [],
        );
    }

    /** The history of each path: of those whose path it is, the one that named it last. */
    byPath(): Map<string, NamedPath> {
        const newest = new Map<string, NamedPath>();
        for (const named of this.paths()) {
            const held = newest.get(named.path);
            if (!held || compareStamps(named, held) > 0) {
                newest.set(named.path, named);
            }
        }
        return newest;
    }

    /** The history that names `rel` last, or null when none does. */
    at(rel: string): NamedPath | null {
        return this.byPath().get(rel) ?? null;
    }

    /** Whether history `historyId` has a file, or a record to write to one. */
    has(historyId: string): boolean {
        return this.named.has(historyId);
    }

    /** The path history `historyId` names last, or null when it names none. */
    pathOf(historyId: string): string | null {
        return this.named.get(historyId)?.path ?? null;
    }
}
