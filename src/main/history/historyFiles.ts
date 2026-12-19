import fs from 'node:fs';
import { stripPatchVersionStamp } from '../../shared/patchVersionStamp';
import { parseLines, type HistoryRecord } from './historyRecords';

/** A file's size and modification time, which tell whether another writer appended. */
export interface FileStamp {
    size: number;
    mtimeMs: number;
}

/** The text of the patch file at `absPath` as the editor holds it, or null when unreadable. */
export async function readPatchText(absPath: string): Promise<string | null> {
    try {
        return stripPatchVersionStamp(
            await fs.promises.readFile(absPath, 'utf8'),
        );
    } catch {
        return null;
    }
}

/** `file`'s stamp, or null when it does not exist. */
export async function statOf(file: string): Promise<FileStamp | null> {
    try {
        const { mtimeMs, size } = await fs.promises.stat(file);
        return { mtimeMs, size };
    } catch {
        return null;
    }
}

/** The records of `file` and its size and mtime before reading; none when missing. */
export async function readHistoryFile(file: string): Promise<{
    known: FileStamp | null;
    records: HistoryRecord[];
}> {
    const known = await statOf(file);
    if (!known) {
        return { known, records: [] };
    }
    try {
        return {
            known,
            records: parseLines(await fs.promises.readFile(file, 'utf8')),
        };
    } catch {
        return { known: null, records: [] };
    }
}
