import {
    readHistoryFile,
    stampAfterAppend,
    type FileAppend,
    type FileStamp,
} from './historyFiles';
import { foldHistory, type HistoryFold } from './historyFold';
import type { HeadNode } from './historyHeads';
import type { HistoryRecord } from './historyRecords';
import type { HistoryWriter } from './historyWriter';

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
    /** Every record read or appended, by id. */
    private readonly records = new Map<string, HistoryRecord>();
    /** `records` folded, until they next change. */
    private folded: HistoryFold | null = null;
    /** The file's stamp when its records were last all in `records`; null before it exists. */
    private known: FileStamp | null = null;
    /** Records the file lost since they were in it, written back ahead of the next one. */
    private lost: HistoryRecord[] = [];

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
        return [...this.records.values()].some(({ t }) => t === 'path');
    }

    /** Adds `record` and queues it on `writer`, after any the file lost. */
    append(writer: HistoryWriter, record: HistoryRecord): void {
        this.hold(record);
        writer.writeBack(this.historyId, this.lost.splice(0));
        writer.append(this.historyId, record);
    }

    /** Notes `append`, of this app's own, to the file. */
    appended(append: FileAppend): void {
        this.known = stampAfterAppend(this.known, append);
    }

    /**
     * Reads the file again when another writer changed it, and returns the
     * records that writer added. Those it took out, as switching Git branches
     * does, stay in the history.
     */
    async refresh(writer: HistoryWriter): Promise<HistoryRecord[]> {
        const pending = () =>
            writer.pending(this.historyId).map(({ id }) => id);
        const queued = pending();
        const read = await readHistoryFile(writer.fileOf(this.historyId), {
            since: this.known,
        });
        if (!read) {
            return [];
        }
        const { records, stamp } = read;
        const arrived = records.filter(({ id }) => !this.records.has(id));
        for (const record of records) {
            this.hold(record);
        }
        const written = new Set([
            ...records.map(({ id }) => id),
            ...queued,
            ...pending(),
        ]);
        this.lost = [...this.records.values()].filter(
            ({ id }) => !written.has(id),
        );
        this.known = stamp;
        return arrived;
    }

    /**
     * Becomes history `historyId`, whose patch's header holds that id, and
     * whose file has none of its records. Returns them, but for the paths.
     */
    moveTo(historyId: string): HistoryRecord[] {
        const records = [...this.records.values()];
        this.historyId = historyId;
        this.header = historyId;
        this.known = null;
        this.lost = [];
        this.records.clear();
        this.folded = null;
        return records.filter(({ t }) => t !== 'path');
    }

    private hold(record: HistoryRecord): void {
        this.records.set(record.id, record);
        this.folded = null;
    }
}
