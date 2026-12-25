import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import {
    isSessionUntitledPath,
    normalizeLf,
    normalizeSessionRelPath,
} from '../../shared/sessionPaths';
import { isIgnoredName } from '../workspaceTree';

/**
 * Normalize a workspace-relative path to POSIX format, rejecting traversal,
 * absolute paths, Windows drive prefixes, and ignored/hidden segments.
 */
export function normalizeRelativePath(relPath: string): string {
    const normalized = normalizeSessionRelPath(relPath);
    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '..' || isIgnoredName(seg))) {
        throw new Error(`Disallowed workspace path: ${relPath}`);
    }
    return normalized;
}

function isInsideRoot(rootReal: string, candidate: string): boolean {
    return candidate === rootReal || candidate.startsWith(rootReal + path.sep);
}

/**
 * Resolve `relPath` inside `workspaceRoot` and verify via `lstatSync` /
 * `realpathSync` that neither existing nor dangling symlinks can escape the
 * workspace root.
 */
export function resolveInsideWorkspace(
    workspaceRoot: string,
    relPath: string,
): string {
    const normalized = normalizeRelativePath(relPath);
    if (isSessionUntitledPath(normalized)) {
        throw new Error(`Untitled buffer has no disk path: ${relPath}`);
    }
    const rootReal = fs.realpathSync(path.resolve(workspaceRoot));
    const full = path.resolve(rootReal, normalized);
    if (!isInsideRoot(rootReal, full)) {
        throw new Error(`Path escapes workspace: ${relPath}`);
    }

    // Walk component-by-component from `rootReal` using `lstatSync` so even a
    // dangling symlink pointing outside the workspace is caught before write.
    let current = rootReal;
    for (const seg of normalized.split('/')) {
        current = path.join(current, seg);
        let lstat: fs.Stats;
        try {
            lstat = fs.lstatSync(current);
        } catch {
            // Remaining segments do not exist yet inside verified ancestor.
            break;
        }
        if (lstat.isSymbolicLink()) {
            let resolved: string;
            try {
                resolved = fs.realpathSync(current);
            } catch {
                // Reject dangling symlinks outright so chained symlinks or
                // dangling targets through linked folders can never escape.
                throw new Error(
                    `Dangling symlink escapes workspace: ${relPath}`,
                );
            }
            if (!isInsideRoot(rootReal, resolved)) {
                throw new Error(`Symlink escapes workspace: ${relPath}`);
            }
        }
    }
    return full;
}

export interface HostFsHooks {
    readFileForEditor?: (absPath: string) => Promise<string>;
    writeFileFromEditor?: (
        absPath: string,
        content: string,
        fresh: boolean,
    ) => Promise<void>;
    trashPath?: (absPath: string) => Promise<void>;
}

/** Read a workspace file for editor/Yjs display, normalized to LF. */
export async function readDiskForEditor(
    absPath: string,
    hooks: HostFsHooks,
): Promise<string> {
    const raw = hooks.readFileForEditor
        ? await hooks.readFileForEditor(absPath)
        : await fsp.readFile(absPath, 'utf8');
    return normalizeLf(raw);
}

/** Write editor/Yjs content to disk, creating parent directories if needed. */
export async function writeDiskFromEditor(
    absPath: string,
    content: string,
    hooks: HostFsHooks,
    fresh = false,
): Promise<void> {
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    if (hooks.writeFileFromEditor) {
        await hooks.writeFileFromEditor(absPath, content, fresh);
    } else {
        await fsp.writeFile(absPath, content, 'utf8');
    }
}

/** Rename a workspace file or folder, falling back to copy+remove on `EXDEV`. */
export async function renameWorkspacePath(
    absOld: string,
    absNew: string,
): Promise<void> {
    if (fs.existsSync(absNew)) {
        const oldStat = await fsp.stat(absOld);
        const newStat = await fsp.stat(absNew);
        const sameInode =
            oldStat.ino !== 0 &&
            oldStat.ino === newStat.ino &&
            oldStat.dev === newStat.dev;
        if (!sameInode) {
            throw new Error(
                `Destination already exists: ${path.basename(absNew)}`,
            );
        }
    }
    await fsp.mkdir(path.dirname(absNew), { recursive: true });
    try {
        await fsp.rename(absOld, absNew);
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') {
            throw err;
        }
        await fsp.cp(absOld, absNew, {
            recursive: true,
            verbatimSymlinks: true,
        });
        await fsp.rm(absOld, { force: true, recursive: true });
    }
}

/** Delete or move a workspace path to the OS trash. */
export async function deleteWorkspacePath(
    absPath: string,
    hooks: HostFsHooks,
): Promise<void> {
    if (hooks.trashPath) {
        await hooks.trashPath(absPath);
    } else {
        await fsp.rm(absPath, { force: true, recursive: true });
    }
}
