import fs from 'node:fs';
import path from 'node:path';
import {
    appendLines,
    readHistoryFile,
    statOf,
    unlessFailed,
    type FileAppend,
} from './historyFiles';
import { serialize, type HistoryRecord } from './historyRecords';
import { TaskQueue } from './taskQueue';

/** Lets git merge two machines' copies of a history file line by line. */
export const UNION_MERGE_LINE = 'history/**/*.jsonl merge=union';

const FLUSH_INTERVAL_MS = 300;
const RETRY_MS = 5_000;

/** The history file of root `historyId` in the `.shoreline` folder `shorelineDir`. */
export function historyFilePath(
    shorelineDir: string,
    historyId: string,
): string {
    return path.join(shorelineDir, 'history', `${historyId}.jsonl`);
}

/** Creates `dir`, in a folder that must exist, unless it is there. */
async function makeDir(dir: string): Promise<void> {
    try {
        await fs.promises.mkdir(dir);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
            throw error;
        }
    }
}

/** Whether the disk itself holds all of `file`, which it is made to. */
async function isSynced(file: string): Promise<boolean> {
    try {
        const handle = await fs.promises.open(file, 'r+');
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
        return true;
    } catch {
        return false;
    }
}

/** Adds the union merge line to `.gitattributes` unless it has it. */
async function ensureGitAttributes(shorelineDir: string): Promise<void> {
    const file = path.join(shorelineDir, '.gitattributes');
    const text = (await statOf(file))
        ? await fs.promises.readFile(file, 'utf8')
        : '';
    if (!text.split(/\r?\n/).some((line) => line.trim() === UNION_MERGE_LINE)) {
        await appendLines(file, `${UNION_MERGE_LINE}\n`);
    }
}

/**
 * Appends records to the history files of one workspace's `.shoreline`
 * folder, in batches: every 300 ms, or at once on `flush`. Each file's batch
 * is one append, so a crash tears at most its last line, and a file that
 * does not end with a newline gets one first, so a torn line stays one line.
 * Appends never reject: a failed one is logged and tried again every 5 s,
 * ahead of the records queued after it. A workspace folder that is gone is
 * not created again.
 */
export class HistoryWriter {
    private readonly queues = new Map<string, HistoryRecord[]>();
    /** Records taken from the queues to write and not yet appended, by history id. */
    private readonly unwritten = new Map<string, HistoryRecord[]>();
    /** The histories whose file may hold some of the records to write already. */
    private readonly unsure = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private readonly writes = new TaskQueue();
    private hasAttributes = false;
    private failing = false;

    constructor(
        private readonly shorelineDir: string,
        private readonly onAppended: (
            historyId: string,
            append: FileAppend,
        ) => void = () => {},
    ) {}

    /** The history file of `historyId`. */
    fileOf(historyId: string): string {
        return historyFilePath(this.shorelineDir, historyId);
    }

    /** Queues `record` for the history file of `historyId`. */
    append(historyId: string, record: HistoryRecord): void {
        const queue = this.queues.get(historyId);
        if (queue) {
            queue.push(record);
        } else {
            this.queues.set(historyId, [record]);
        }
        this.schedule(FLUSH_INTERVAL_MS);
    }

    /** Queues those of `records` that `historyId`'s file still lacks once they are written. */
    writeBack(historyId: string, records: readonly HistoryRecord[]): void {
        const queued = new Set(this.pending(historyId).map(({ id }) => id));
        for (const record of records.filter(({ id }) => !queued.has(id))) {
            this.unsure.add(historyId);
            this.append(historyId, record);
        }
    }

    /**
     * Writes the records in history file `file` that `historyId`'s lacks, but
     * for the paths. False while `file` cannot be read or its own written:
     * once it is true, a power cut leaves them there too.
     */
    async take(historyId: string, file: string): Promise<boolean> {
        const read = await unlessFailed(readHistoryFile(file), true);
        if (!read) {
            return false;
        }
        this.writeBack(
            historyId,
            read.records.filter(({ t }) => t !== 'path'),
        );
        await this.flush();
        return (
            this.pending(historyId).length === 0 &&
            (await isSynced(this.fileOf(historyId)))
        );
    }

    /** The records for `historyId`'s file not yet on disk, oldest first. */
    pending(historyId: string): HistoryRecord[] {
        return [
            ...(this.unwritten.get(historyId) ?? []),
            ...(this.queues.get(historyId) ?? []),
        ];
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
                ...queue,
            ]);
        }
        this.queues.clear();
        return this.writes.run(() => this.writeUnwritten());
    }

    /** Deletes `historyId`'s file and drops what is queued for it. */
    remove(historyId: string): Promise<void> {
        this.queues.delete(historyId);
        return this.writes.run(async () => {
            this.unwritten.delete(historyId);
            await fs.promises.rm(this.fileOf(historyId), { force: true });
        });
    }

    private schedule(ms: number): void {
        this.timer ??= setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, ms);
    }

    private async writeUnwritten(): Promise<void> {
        for (const [historyId, records] of [...this.unwritten]) {
            if (!(await this.write(historyId, records))) {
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
        records: readonly HistoryRecord[],
    ): Promise<boolean> {
        const file = this.fileOf(historyId);
        const isUnsure = this.unsure.delete(historyId);
        try {
            await makeDir(this.shorelineDir);
            await makeDir(path.dirname(file));
            const lacking = isUnsure
                ? await this.lackedBy(file, records)
                : records;
            const append = await appendLines(
                file,
                lacking.map(serialize).join(''),
            );
            this.failing = false;
            if (!this.hasAttributes || !append.before) {
                await this.addAttributes();
            }
            this.onAppended(historyId, append);
            return true;
        } catch (error) {
            // The append may have written some of them before it failed.
            this.unsure.add(historyId);
            if (!this.failing) {
                console.warn(`History write to ${file} failed:`, error);
            }
            this.failing = true;
            return false;
        }
    }

    /** Those of `records` not in `file`. */
    private async lackedBy(
        file: string,
        records: readonly HistoryRecord[],
    ): Promise<readonly HistoryRecord[]> {
        const read = (await readHistoryFile(file))!;
        const ids = new Set(read.records.map(({ id }) => id));
        return records.filter(({ id }) => !ids.has(id));
    }

    /** Asks git for union merges; histories are written all the same when that fails. */
    private async addAttributes(): Promise<void> {
        this.hasAttributes = true;
        try {
            await ensureGitAttributes(this.shorelineDir);
        } catch (error) {
            console.warn(
                `${this.shorelineDir} has no usable .gitattributes:`,
                error,
            );
        }
    }
}
