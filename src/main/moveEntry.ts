import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const { promises: fsp } = fs;

/** Thrown when something else already has the name an entry would take. */
export class DestinationTakenError extends Error {
    constructor(destination: string) {
        super(`Destination already exists: ${path.basename(destination)}`);
    }
}

const foldCase = (file: string) => file.normalize('NFC').toLowerCase();

/** What sits at `file` itself, not where a link there points, or null. */
async function entryAt(file: string): Promise<fs.Stats | null> {
    try {
        return await fsp.lstat(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

async function assertFree(from: string, to: string): Promise<void> {
    const taken = await entryAt(to);
    if (!taken) {
        return;
    }
    // Where names ignore case, a rename that only changes case finds the
    // entry itself.
    const source = await fsp.lstat(from);
    const isItself =
        foldCase(from) === foldCase(to) &&
        taken.ino === source.ino &&
        taken.dev === source.dev;
    if (!isItself) {
        throw new DestinationTakenError(to);
    }
}

/** Moves the link `from`, whose `target` is relative to its folder, so that it
 *  still points at the same place from `to`. */
async function moveRelativeLink(
    from: string,
    to: string,
    target: string,
): Promise<void> {
    const pointsAt = path.resolve(
        await fsp.realpath(path.dirname(from)),
        target,
    );
    const folder = await fsp.realpath(path.dirname(to));
    const isFolder = await fsp.stat(from).then(
        (stat) => stat.isDirectory(),
        () => false,
    );
    await fsp.symlink(
        path.relative(folder, pointsAt),
        to,
        isFolder ? 'dir' : 'file',
    );
    await fsp.unlink(from);
}

/** Moves `from` to another drive. The copy takes its name once complete, so
 *  one that fails leaves nothing there. */
async function moveAcrossDrives(from: string, to: string): Promise<void> {
    const partial = path.join(path.dirname(to), `.moving-${randomUUID()}`);
    try {
        await fsp.cp(from, partial, {
            preserveTimestamps: true,
            recursive: true,
            verbatimSymlinks: true,
        });
        await assertFree(from, to);
        await fsp.rename(partial, to);
    } catch (error) {
        await fsp.rm(partial, { force: true, recursive: true });
        throw error;
    }
    await fsp.rm(from, { recursive: true });
}

/**
 * Moves or renames a file, a folder or a link, creating the folder it goes to.
 * It never replaces anything, not even a broken link: a taken name throws
 * `DestinationTakenError`.
 */
export async function moveEntry(from: string, to: string): Promise<void> {
    await assertFree(from, to);
    await fsp.mkdir(path.dirname(to), { recursive: true });

    const source = await fsp.lstat(from);
    if (source.isSymbolicLink() && path.dirname(from) !== path.dirname(to)) {
        const target = await fsp.readlink(from);
        if (!path.isAbsolute(target)) {
            await moveRelativeLink(from, to, target);
            return;
        }
    }
    try {
        await fsp.rename(from, to);
    } catch (error) {
        // A linked folder can sit on another drive, where a rename cannot
        // reach.
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
            throw error;
        }
        await moveAcrossDrives(from, to);
    }
}
