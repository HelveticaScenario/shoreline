import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isWithin } from './workspacePaths';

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

/** Makes the link `link`, in the real folder `folder`, to what a link in
 *  `oldFolder` with the relative `target` points at. */
async function relink(
    link: string,
    folder: string,
    oldFolder: string,
    target: string,
): Promise<void> {
    const pointsAt = path.resolve(oldFolder, target);
    const isFolder = await fsp.stat(pointsAt).then(
        (stat) => stat.isDirectory(),
        () => false,
    );
    await fsp.symlink(
        path.relative(folder, pointsAt),
        link,
        isFolder ? 'dir' : 'file',
    );
}

/** Points the relative links inside `folder`, moved here from `oldFolder`, at
 *  what they pointed at there. Both are real paths. One that cannot be changed
 *  stays as it is, since the folder has moved. */
async function relinkInside(folder: string, oldFolder: string): Promise<void> {
    const read = async (dir: string): Promise<void> => {
        const oldDir = path.join(oldFolder, path.relative(folder, dir));
        for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
            const file = path.join(dir, item.name);
            if (item.isDirectory()) {
                await read(file);
            } else if (item.isSymbolicLink()) {
                const target = await fsp.readlink(file);
                const pointsAt = path.resolve(oldDir, target);
                if (path.isAbsolute(target) || isWithin(oldFolder, pointsAt)) {
                    continue;
                }
                const partial = path.join(dir, `.moving-${randomUUID()}`);
                try {
                    await relink(partial, dir, oldDir, target);
                    await fsp.rename(partial, file);
                } catch (error) {
                    await fsp.rm(partial, { force: true });
                    console.error(`Failed to update the link ${file}:`, error);
                }
            }
        }
    };
    try {
        await read(folder);
    } catch (error) {
        console.error(`Failed to update the links in ${folder}:`, error);
    }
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
 * Relative links, also those inside a folder, still point where they did.
 * It never replaces anything, not even a broken link: a taken name throws
 * `DestinationTakenError`.
 */
export async function moveEntry(from: string, to: string): Promise<void> {
    await assertFree(from, to);
    await fsp.mkdir(path.dirname(to), { recursive: true });

    const source = await fsp.lstat(from);
    const changesFolder = path.dirname(from) !== path.dirname(to);
    if (source.isSymbolicLink() && changesFolder) {
        const target = await fsp.readlink(from);
        if (!path.isAbsolute(target)) {
            const oldFolder = await fsp.realpath(path.dirname(from));
            const folder = await fsp.realpath(path.dirname(to));
            await relink(to, folder, oldFolder, target);
            await fsp.unlink(from);
            return;
        }
    }
    const oldPath = source.isDirectory() ? await fsp.realpath(from) : from;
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
    if (source.isDirectory() && changesFolder) {
        await relinkInside(await fsp.realpath(to), oldPath);
    }
}
