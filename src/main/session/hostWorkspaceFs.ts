import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import {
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

/**
 * Resolve `relPath` inside `workspaceRoot` and verify via `realpathSync` that
 * existing ancestor symlinks cannot escape the workspace root.
 */
export function resolveInsideWorkspace(
    workspaceRoot: string,
    relPath: string,
): string {
    const normalized = normalizeRelativePath(relPath);
    const rootReal = fs.realpathSync(path.resolve(workspaceRoot));
    const full = path.resolve(rootReal, normalized);
    if (full !== rootReal && !full.startsWith(rootReal + path.sep)) {
        throw new Error(`Path escapes workspace: ${relPath}`);
    }
    let probe = full;
    while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) {
            break;
        }
        probe = parent;
    }
    if (fs.existsSync(probe)) {
        const probeReal = fs.realpathSync(probe);
        if (
            probeReal !== rootReal &&
            !probeReal.startsWith(rootReal + path.sep)
        ) {
            throw new Error(`Symlink escapes workspace: ${relPath}`);
        }
    }
    return full;
}

export interface HostFsHooks {
    readFileForEditor?: (absPath: string) => Promise<string>;
    writeFileFromEditor?: (absPath: string, content: string) => Promise<void>;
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
): Promise<void> {
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    if (hooks.writeFileFromEditor) {
        await hooks.writeFileFromEditor(absPath, content);
    } else {
        await fsp.writeFile(absPath, content, 'utf8');
    }
}

/**
 * Create a new file atomically (failing with `EEXIST` if it already exists),
 * then write the normalized editor content.
 */
export async function createFileAtomic(
    absPath: string,
    content: string,
    hooks: HostFsHooks,
): Promise<void> {
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    const handle = await fsp.open(absPath, 'wx');
    await handle.close();
    try {
        await writeDiskFromEditor(absPath, content, hooks);
    } catch (err) {
        await fsp.rm(absPath, { force: true }).catch(() => {});
        throw err;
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
        if (oldStat.ino !== newStat.ino) {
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
        await fsp.cp(absOld, absNew, { recursive: true });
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
