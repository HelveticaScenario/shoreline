import {
    readHistoryFile,
    sameStamp,
    statOf,
    type FileStamp,
} from './historyFiles';
import { foldHistory, type HistoryFold } from './historyFold';
import type { HeadNode } from './historyHeads';
import type { HistoryRecord } from './historyRecords';
import type { AppendResult, HistoryWriter } from './historyWriter';

/** The live state of one patch's history. */
export interface PatchHistory {
    /** Names the history's file. An untitled buffer's changes when it is saved. */
    historyId: string;
    /** The update the next one follows, or null before the first. */
    updateHead: HeadNode | null;
}

/** One patch's history in memory, and how much of its file is in it. */
export class OpenHistory implements PatchHistory {
    updateHead: HeadNode | null = null;
    /** Every record read or written, by id. */
    private readonly records = new Map<string, HistoryRecord>();
    /** `records` folded, until they next change. */
    private folded: HistoryFold | null = null;
    /** The file's size and mtime as last read or appended by this store; null before it exists. */
    private known: FileStamp | null = null;
    /** Another writer changed the file since `known`, so the file is read again before use. */
    private stale = true;
    /** Records the file lost since they were in it, written back ahead of the next one. */
    private missing: HistoryRecord[] = [];

    /** `header` is the id the patch file's header held when this history was found. */
    constructor(
        public historyId: string,
        public header: string | null,
    ) {}

    get fold(): HistoryFold {
        this.folded ??= foldHistory(this.records.values());
        return this.folded;
    }

    /** The history folded with `added` in it. */
    foldWith(added: readonly HistoryRecord[]): HistoryFold {
        return added.length === 0
            ? this.fold
            : foldHistory([...this.records.values(), ...added]);
    }

    /** Whether any record names the patch's path. */
    get namesPath(): boolean {
        return this.held().some(({ t }) => t === 'path');
    }

    held(): HistoryRecord[] {
        return [...this.records.values()];
    }

    hold(record: HistoryRecord): void {
        this.records.set(record.id, record);
        this.folded = null;
    }

    /** The records to write back to the file, once. */
    takeMissing(): HistoryRecord[] {
        return this.missing.splice(0);
    }

    /**
     * Reads the file again when another writer changed it, for the records
     * that writer added. Records it took out, as switching Git branches does,
     * stay in the history and are noted as missing from the file.
     */
    async refresh(writer: HistoryWriter): Promise<HistoryRecord[]> {
        const file = writer.fileOf(this.historyId);
        const now = await statOf(file);
        if (!this.stale && sameStamp(now, this.known)) {
            return [];
        }
        const pendingIds = () =>
            writer.pending(this.historyId).map(({ id }) => id);
        const queued = pendingIds();
        const { known, records } = await readHistoryFile(file);
        if (now && !known) {
            // Unreadable for now, which says nothing about what it holds.
            return [];
        }
        // This store's own appends stay pending until it hears of them.
        const own = new Set([...queued, ...pendingIds()]);
        const arrived = records.filter(
            ({ id }) => !this.records.has(id) && !own.has(id),
        );
        for (const record of records) {
            this.hold(record);
        }
        const onDisk = new Set(records.map(({ id }) => id));
        this.missing = this.held().filter(
            ({ id }) => !onDisk.has(id) && !own.has(id),
        );
        this.known = known;
        this.stale = false;
        return arrived;
    }

    /**
     * Notes this store's own append: the file is current when nothing else
     * wrote to it before or during the append.
     */
    appended({ after, records, sizeBefore, written }: AppendResult): void {
        for (const record of records) {
            this.hold(record);
        }
        if (
            sizeBefore === (this.known?.size ?? 0) &&
            after.size === sizeBefore + written
        ) {
            this.known = { mtimeMs: after.mtimeMs, size: after.size };
        } else {
            this.stale = true;
        }
    }
}
