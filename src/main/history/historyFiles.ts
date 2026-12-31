import fs from 'node:fs';
import {
    patchIdOf,
    stripPatchVersionStamp,
} from '../../shared/patchVersionStamp';
import { normalizeLf } from '../../shared/sessionPaths';
import { parseLines, type HistoryRecord } from './historyRecords';

const { O_APPEND, O_CREAT, O_RDONLY, O_RDWR } = fs.constants;

/**
 * Refuses to open a link, as one a workspace came with could lead anywhere.
 * Windows has no such flag, so what is there is looked at before it is opened.
 */
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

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

/** What an append did to a file. */
export interface FileAppend {
    /** The file's stamp before it, or null when it did not exist. */
    before: FileStamp | null;
    after: FileStamp | null;
    /** The bytes it wrote. */
    written: number;
}

/** The patch file at `absPath`, or null when unreadable. */
export function readPatchFile(absPath: string): PatchFile | null {
    try {
        const content = normalizeLf(fs.readFileSync(absPath, 'utf8'));
        return {
            id: patchIdOf(content),
            text: stripPatchVersionStamp(content),
        };
    } catch {
        return null;
    }
}

const sameStamp = (a: FileStamp | null, b: FileStamp | null): boolean =>
    a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;

/** Whether file access failed with `error` because there is no such file or folder. */
export const isMissing = (error: unknown): boolean =>
    ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** What `read` gives; undefined when it fails and `goOn` says to go on without. */
export async function unlessFailed<T>(
    read: Promise<T>,
    goOn: boolean,
): Promise<T | undefined> {
    try {
        return await read;
    } catch (error) {
        if (goOn) {
            return undefined;
        }
        throw error;
    }
}

/** What is at `file`, be it a link, or null when nothing is. */
async function lstatOf(file: string): Promise<fs.Stats | null> {
    try {
        return await fs.promises.lstat(file);
    } catch (error) {
        if (isMissing(error)) {
            return null;
        }
        throw error;
    }
}

const stampOf = ({ mtimeMs, size }: fs.Stats): FileStamp => ({ mtimeMs, size });

/** `file`'s stamp, or null when there is no such file; a link or a pipe is none. */
export async function statOf(file: string): Promise<FileStamp | null> {
    const stats = await lstatOf(file);
    return stats?.isFile() ? stampOf(stats) : null;
}

/**
 * The stamp of a file whose content up to `known` has been read, after an
 * append of this app's own: the file's new one, unless another writer got in
 * before or during the append, whose lines are then still to be read.
 */
export const stampAfterAppend = (
    known: FileStamp | null,
    { after, before, written }: FileAppend,
): FileStamp | null =>
    sameStamp(known, before) && after?.size === (before?.size ?? 0) + written
        ? after
        : known;

/**
 * The records of history file `file`, only those whose line holds `holding`
 * when given, and its stamp just before they were read. A missing file has
 * none. Null when the file is as it was at `since`. Rejects when it cannot be
 * read.
 */
export async function readHistoryFile(
    file: string,
    { holding, since }: { holding?: string; since?: FileStamp | null } = {},
): Promise<{ stamp: FileStamp | null; records: HistoryRecord[] } | null> {
    const stamp = await statOf(file);
    if (since !== undefined && sameStamp(stamp, since)) {
        return null;
    }
    const records: HistoryRecord[] = [];
    if (!stamp) {
        return { records, stamp };
    }
    const handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW);
    let rest = '';
    for await (const chunk of handle.createReadStream({
        encoding: 'utf8',
    }) as AsyncIterable<string>) {
        const end = chunk.lastIndexOf('\n') + 1;
        if (end === 0) {
            rest += chunk;
            continue;
        }
        records.push(...parseLines(rest + chunk.slice(0, end), holding));
        rest = chunk.slice(end);
    }
    records.push(...parseLines(rest, holding));
    return { records, stamp };
}

/** Appends `lines` to `file`, on a line of their own when its last one is torn. */
export async function appendLines(
    file: string,
    lines: string,
): Promise<FileAppend> {
    const there = await lstatOf(file);
    if (there && !there.isFile()) {
        throw new Error(`${file} is not a file`);
    }
    const handle = await fs.promises.open(
        file,
        O_APPEND | O_CREAT | O_RDWR | O_NOFOLLOW,
    );
    let text = lines;
    try {
        const { size } = await handle.stat();
        if (size > 0) {
            const last = Buffer.alloc(1);
            await handle.read(last, 0, 1, size - 1);
            text = last[0] === 0x0a ? lines : `\n${lines}`;
        }
        await handle.appendFile(text, 'utf8');
    } finally {
        await handle.close();
    }
    return {
        after: await statOf(file),
        before: there && stampOf(there),
        written: Buffer.byteLength(text, 'utf8'),
    };
}
