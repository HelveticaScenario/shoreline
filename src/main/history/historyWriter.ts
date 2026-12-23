import fs from 'node:fs';
import path from 'node:path';
import { serialize, type HistoryRecord } from './historyRecords';

/** Lets git merge two machines' copies of a history file line by line. */
export const UNION_MERGE_LINE = 'history/**/*.jsonl merge=union';

const FLUSH_INTERVAL_MS = 300;
const RETRY_MS = 5_000;

/** A record, or one whose final form, like its facet summary, is built at flush time. */
export type PendingRecord = HistoryRecord | (() => HistoryRecord);

/** What a flush appended to one history file. */
export interface AppendResult {
    historyId: string;
    records: HistoryRecord[];
    /** The file's size before the append, 0 when it did not exist. */
    sizeBefore: number;
    /** The file's size and mtime just after the append. */
    after: fs.Stats;
    /** Bytes the append wrote. */
    written: number;
}

/** The history file of root `historyId` in the `.shoreline` folder `shorelineDir`. */
export function historyFilePath(
    shorelineDir: string,
    historyId: string,
): string {
    return path.join(shorelineDir, 'history', `${historyId}.jsonl`);
}

/** The size of `file` and whether its last byte is a newline; size 0 when missing. */
async function tailOf(
    file: string,
): Promise<{ size: number; endsWithNewline: boolean }> {
    let handle: fs.promises.FileHandle;
    try {
        handle = await fs.promises.open(file, 'r');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { endsWithNewline: true, size: 0 };
        }
        throw error;
    }
    try {
        const { size } = await handle.stat();
        if (size === 0) {
            return { endsWithNewline: true, size };
        }
        const last = Buffer.alloc(1);
        await handle.read(last, 0, 1, size - 1);
        return { endsWithNewline: last[0] === 0x0a, size };
    } finally {
        await handle.close();
    }
}

/** Creates `.gitattributes` with the union merge line, or adds the line when it lacks it. */
async function ensureGitAttributes(shorelineDir: string): Promise<void> {
    const file = path.join(shorelineDir, '.gitattributes');
    let text: string;
    try {
        text = await fs.promises.readFile(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
        await fs.promises.writeFile(file, `${UNION_MERGE_LINE}\n`);
        return;
    }
    if (text.split(/\r?\n/).some((line) => line.trim() === UNION_MERGE_LINE)) {
        return;
    }
    const separator = text === '' || text.endsWith('\n') ? '' : '\n';
    await fs.promises.appendFile(file, `${separator}${UNION_MERGE_LINE}\n`);
}

/** `pending` built, leaving out a record whose builder fails. */
function build(pending: readonly PendingRecord[]): HistoryRecord[] {
    const records: HistoryRecord[] = [];
    for (const record of pending) {
        try {
            records.push(typeof record === 'function' ? record() : record);
        } catch (error) {
            console.warn('History record dropped:', error);
        }
    }
    return records;
}

/**
 * Appends records to the history files of one workspace's `.shoreline`
 * folder, in batches: every 300 ms, or at once on `flush`. Each file's batch
 * is one append, so a crash tears at most its last line, and a file that
 * does not end with a newline gets one first, so a torn line stays one line.
 * Appends never reject: a failed one is logged and tried again every 5 s,
 * ahead of the records queued after it.
 */
export class HistoryWriter {
    private readonly queues = new Map<string, PendingRecord[]>();
    /** Records taken from the queues to write and not yet appended, by history id. */
    private readonly unwritten = new Map<string, HistoryRecord[]>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private writes: Promise<void> = Promise.resolve();
    private attributesWritten = false;
    private failing = false;

    constructor(
        private readonly shorelineDir: string,
        private readonly onAppended: (result: AppendResult) => void = () => {},
    ) {}

    /** Queues `record` for the history file of `historyId`. */
    append(historyId: string, record: PendingRecord): void {
        const queue = this.queues.get(historyId);
        if (queue) {
            queue.push(record);
        } else {
            this.queues.set(historyId, [record]);
        }
        this.schedule(FLUSH_INTERVAL_MS);
    }

    /** The records for `historyId`'s file not yet on disk, oldest first, built now. */
    pending(historyId: string): HistoryRecord[] {
        const queue = this.queues.get(historyId);
        const built = queue ? build(queue) : [];
        if (queue) {
            this.queues.set(historyId, built);
        }
        return [...(this.unwritten.get(historyId) ?? []), ...built];
    }

    /** Writes every queued record; settles once they and every earlier write are on disk, or failed. */
    flush(): Promise<void> {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        for (const [historyId, queue] of this.queues) {
            this.unwritten.set(historyId, [
                ...(this.unwritten.get(historyId) ?? []),
                ...build(queue),
            ]);
        }
        this.queues.clear();
        this.writes = this.writes.then(() => this.writeUnwritten());
        return this.writes;
    }

    private schedule(ms: number): void {
        this.timer ??= setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, ms);
    }

    private async writeUnwritten(): Promise<void> {
        for (const [historyId, records] of [...this.unwritten]) {
            if (
                records.length === 0 ||
                !(await this.write(historyId, records))
            ) {
                continue;
            }
            const rest = this.unwritten.get(historyId)!.slice(records.length);
            if (rest.length > 0) {
                this.unwritten.set(historyId, rest);
            } else {
                this.unwritten.delete(historyId);
            }
        }
        if (this.unwritten.size > 0) {
            this.schedule(RETRY_MS);
        }
    }

    /** Appends `records` to `historyId`'s file; false when that failed. */
    private async write(
        historyId: string,
        records: HistoryRecord[],
    ): Promise<boolean> {
        const file = historyFilePath(this.shorelineDir, historyId);
        let sizeBefore: number;
        let text: string;
        try {
            await fs.promises.mkdir(path.dirname(file), { recursive: true });
            const tail = await tailOf(file);
            if (!this.attributesWritten || tail.size === 0) {
                await ensureGitAttributes(this.shorelineDir);
                this.attributesWritten = true;
            }
            sizeBefore = tail.size;
            text =
                (tail.endsWithNewline ? '' : '\n') +
                records.map(serialize).join('');
            await fs.promises.appendFile(file, text, 'utf8');
        } catch (error) {
            if (!this.failing) {
                console.warn(`History write to ${file} failed:`, error);
            }
            this.failing = true;
            return false;
        }
        this.failing = false;
        try {
            this.onAppended({
                after: await fs.promises.stat(file),
                records,
                historyId,
                sizeBefore,
                written: Buffer.byteLength(text, 'utf8'),
            });
        } catch (error) {
            console.warn(`History file ${file} could not be read back:`, error);
        }
        return true;
    }
}
