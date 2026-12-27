import {
    readHistoryFile,
    stampAfterAppend,
    type FileAppend,
    type FileStamp,
    type PatchFile,
} from './historyFiles';
import { foldHistory, type HistoryFold } from './historyFold';
import { headHolding, type HeadNode } from './historyHeads';
import type { HistoryRecord } from './historyRecords';
import type { HistoryWriter } from './historyWriter';

/** The live state of one patch's history. */
export interface PatchHistory {
    /** Names the history's file. An untitled buffer's changes when it is saved. */
    historyId: string;
    /** The update the next one follows, or null before the first. */
    updateHead: HeadNode | null;
    /** Its records folded, those not yet written included. */
    readonly fold: HistoryFold;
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
    /** The id the patch file's header held last; null while none was seen in it. */
    header: string | null = null;
    /** The patch file's text when this history was last found; null while it was never there. */
    fileText: string | null = null;

    constructor(public historyId: string) {}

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
     * does, stay in the history. Rejects when the file cannot be read.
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
     * Notes that `arrived`, from another writer, was read while the patch
     * file was `file`. The head moves when they came with the file's text, as
     * with a Git pull. While that text stays, or was never there to compare,
     * the head does too.
     */
    follow(file: PatchFile | null, arrived: readonly HistoryRecord[]): void {
        const text = file?.text ?? null;
        const isPulled =
            this.fileText !== null &&
            this.fileText !== text &&
            arrived.some((r) => r.t === 'u' && r.src === text);
        if (isPulled || (!this.updateHead && arrived.length > 0)) {
            this.updateHead = headHolding(this.fold, text);
        }
        this.fileText = text ?? this.fileText;
        this.header = file?.id ?? this.header;
    }

    /**
     * Becomes history `historyId`, whose patch's header holds that id. The
     * next record brings the others to its file, but for the paths.
     */
    moveTo(historyId: string): void {
        this.historyId = historyId;
        this.header = historyId;
        this.known = null;
        for (const [id, { t }] of this.records) {
            if (t === 'path') {
                this.records.delete(id);
            }
        }
        this.lost = [...this.records.values()];
    }

    private hold(record: HistoryRecord): void {
        this.records.set(record.id, record);
        this.folded = null;
    }
}
