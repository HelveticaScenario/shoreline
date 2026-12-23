import fs from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import {
    patchIdOf,
    stripPatchVersionStamp,
} from '../../shared/patchVersionStamp';
import { parseLines, type HistoryRecord } from './historyRecords';

/** A file's size and modification time, which tell whether another writer appended. */
export interface FileStamp {
    size: number;
    mtimeMs: number;
}

/** A patch file as the editor holds it, and the history id its header holds. */
export interface PatchFile {
    id: string | null;
    text: string;
}

/** The patch file at `absPath`, or null when unreadable. */
export function readPatchFile(absPath: string): PatchFile | null {
    try {
        const content = fs.readFileSync(absPath, 'utf8');
        return {
            id: patchIdOf(content),
            text: stripPatchVersionStamp(content),
        };
    } catch {
        return null;
    }
}

export const sameStamp = (
    a: FileStamp | null,
    b: FileStamp | null | undefined,
): boolean => a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;

/** `file`'s stamp, or null when it does not exist. */
export async function statOf(file: string): Promise<FileStamp | null> {
    try {
        const { mtimeMs, size } = await fs.promises.stat(file);
        return { mtimeMs, size };
    } catch {
        return null;
    }
}

/** Lines parsed between turns of the event loop, a few milliseconds of work. */
const PARSE_LINES = 200;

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
        const lines = (await fs.promises.readFile(file, 'utf8')).split('\n');
        const records: HistoryRecord[] = [];
        for (let at = 0; at < lines.length; at += PARSE_LINES) {
            if (at > 0) {
                await setImmediate();
            }
            const text = lines.slice(at, at + PARSE_LINES).join('\n');
            records.push(...parseLines(text));
        }
        return { known, records };
    } catch {
        return { known: null, records: [] };
    }
}
