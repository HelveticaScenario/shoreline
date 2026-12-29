import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { isSessionUntitledPath, normalizeLf } from '../../shared/sessionPaths';
import { moveEntry } from '../moveEntry';
import { PathMoves } from '../pathMoves';
import {
    deleteWorkspacePath,
    normalizeRelativePath,
    readDiskForEditor,
    resolveInsideWorkspace,
    writeDiskFromEditor,
} from './hostWorkspaceFs';
import { remapPath } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024;

export interface HostFileStoreHooks {
    readonly workspaceRoot: string;
    readonly docs: WorkspaceDocStore;
    readonly bridge: SessionHostBridge;
    isDisposed: () => boolean;
    onFileSaved: (filePath: string, content: string) => void;
    onPathRenamed: (oldNorm: string, newNorm: string) => void;
    /** After `authorPeerId` saves an untitled buffer as `normalized`. */
    onOverwritten: (normalized: string, authorPeerId: string) => void;
    onPathDeleted: (normalized: string) => void;
    onWorkspaceRefreshed: (
        tree: import('../../shared/ipcTypes').FileTreeEntry[],
        manifest: import('../../shared/sessionTypes').AssetManifestEntry[],
    ) => void;
    rebuildAssetManifest: (
        tree: import('../../shared/ipcTypes').FileTreeEntry[],
    ) => Promise<import('../../shared/sessionTypes').AssetManifestEntry[]>;
}

/**
 * Authoritative Host workspace file I/O coordinator: handles serialized open/load,
 * disk saves, file creation, folder creation, renames, and deletes while keeping
 * `WorkspaceDocStore` and mutation generations coherent.
 */
export class HostFileStore {
    private readonly inFlightOpens = new Map<
        string,
        Promise<{ content: string; savedContent: string; state: Uint8Array }>
    >();
    private readonly moves = new PathMoves(remapPath);
    private fsMutationGen = 0;
    private refreshInFlight: Promise<void> | null = null;
    private refreshDirty = false;

    constructor(private readonly hooks: HostFileStoreHooks) {}

    /**
     * Relist the tree and rebuild the manifest. A call made while a refresh
     * runs joins it, and resolves after a further pass that starts after the call.
     */
    refreshWorkspace(): Promise<void> {
        if (this.hooks.isDisposed()) {
            return Promise.resolve();
        }
        if (this.refreshInFlight) {
            this.refreshDirty = true;
            return this.refreshInFlight;
        }
        this.refreshInFlight = this.runRefresh().finally(() => {
            this.refreshInFlight = null;
        });
        return this.refreshInFlight;
    }

    private async runRefresh(): Promise<void> {
        do {
            this.refreshDirty = false;
            if (this.hooks.isDisposed()) {
                break;
            }
            const tree = await this.hooks.bridge.listWorkspaceTree(
                this.hooks.workspaceRoot,
            );
            const manifest = await this.hooks.rebuildAssetManifest(tree);
            if (this.hooks.isDisposed()) {
                break;
            }
            this.hooks.onWorkspaceRefreshed(tree, manifest);
        } while (this.refreshDirty);
    }

    clearPendingOpens(): void {
        this.inFlightOpens.clear();
    }

    seedInitialBuffers(
        buffers?: ReadonlyArray<{
            path: string;
            content: string;
            savedContent: string;
            yjsState?: Uint8Array;
        }>,
    ): void {
        if (!buffers) {
            return;
        }
        for (const buf of buffers) {
            try {
                const norm = normalizeRelativePath(buf.path);
                this.hooks.docs.ensureDoc(norm, buf.content, buf.yjsState);
                if (!isSessionUntitledPath(norm)) {
                    this.hooks.docs.markSaved(norm, buf.savedContent);
                }
            } catch {
                // Skip paths outside the workspace.
            }
        }
    }

    async loadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        const { docs, workspaceRoot, bridge } = this.hooks;
        const existing = docs.getContent(normalizedPath);
        const existingState = docs.encodeState(normalizedPath);
        if (existing !== null && existingState !== null) {
            return {
                content: existing,
                savedContent: isSessionUntitledPath(normalizedPath)
                    ? ''
                    : (docs.getSavedContent(normalizedPath) ?? existing),
                state: existingState,
            };
        }
        if (isSessionUntitledPath(normalizedPath)) {
            docs.ensureDoc(normalizedPath, '');
            const state = docs.encodeState(normalizedPath)!;
            return { content: '', savedContent: '', state };
        }
        const inFlight = this.inFlightOpens.get(normalizedPath);
        if (inFlight) {
            return inFlight;
        }
        const startMutationGen = this.fsMutationGen;
        const task = (async () => {
            const absPath = resolveInsideWorkspace(
                workspaceRoot,
                normalizedPath,
            );
            const stat = await fsp.stat(absPath);
            if (stat.size > MAX_EDITABLE_FILE_BYTES) {
                throw new Error(
                    `File too large to open as text: ${normalizedPath}`,
                );
            }
            const diskContent = await readDiskForEditor(absPath, bridge);
            if (this.hooks.isDisposed()) {
                throw new Error('Session closed');
            }
            if (
                this.fsMutationGen !== startMutationGen &&
                !fs.existsSync(absPath)
            ) {
                throw new Error(`File no longer exists: ${normalizedPath}`);
            }
            docs.ensureDoc(normalizedPath, diskContent);
            docs.markSaved(normalizedPath, diskContent);
            const state = docs.encodeState(normalizedPath)!;
            return { content: diskContent, savedContent: diskContent, state };
        })().finally(() => {
            this.inFlightOpens.delete(normalizedPath);
        });
        this.inFlightOpens.set(normalizedPath, task);
        return task;
    }

    async saveFile(relativePath: string): Promise<{ savedContent: string }> {
        return this.moves.write(normalizeRelativePath(relativePath), (file) =>
            this.saveDoc(file),
        );
    }

    private async saveDoc(
        normalized: string,
    ): Promise<{ savedContent: string }> {
        const loaded = await this.loadFile(normalized);
        const content =
            this.hooks.docs.getContent(normalized) ?? loaded.content;
        const absPath = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            normalized,
        );
        await writeDiskFromEditor(absPath, content, this.hooks.bridge);
        this.hooks.docs.markSaved(normalized, content);
        this.hooks.bridge.onFileSaved(normalized, content);
        this.hooks.onFileSaved(normalized, content);
        return { savedContent: content };
    }

    async promoteUntitledToFile(
        untitledPath: string,
        filePath: string,
        rawContent: string,
        authorPeerId: string,
    ): Promise<{ path: string; savedContent: string }> {
        const untitledNorm = normalizeRelativePath(untitledPath);
        const fileNorm = normalizeRelativePath(filePath);
        if (!isSessionUntitledPath(untitledNorm)) {
            throw new Error(`Not an untitled buffer: ${untitledPath}`);
        }
        if (isSessionUntitledPath(fileNorm)) {
            throw new Error(`Cannot save untitled buffer to untitled path`);
        }
        const hasLiveDoc = this.hooks.docs.has(untitledNorm);
        // Prefer Host's live collaborative Yjs content over the caller's
        // pre-dialog snapshot so peer edits made while the OS Save dialog was
        // open are never overwritten.
        const content = hasLiveDoc
            ? (this.hooks.docs.getContent(untitledNorm) ??
              normalizeLf(rawContent))
            : normalizeLf(rawContent);
        const absPath = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            fileNorm,
        );
        const existedOnDisk = fs.existsSync(absPath);
        await writeDiskFromEditor(absPath, content, this.hooks.bridge, true);
        if (hasLiveDoc) {
            this.hooks.docs.rename(untitledNorm, fileNorm);
            this.hooks.docs.markSaved(fileNorm, content);
        } else {
            this.hooks.docs.ensureDoc(fileNorm, content);
            this.hooks.docs.markSaved(fileNorm, content);
        }
        this.hooks.bridge.onPathRenamed?.({
            newPath: fileNorm,
            oldPath: untitledNorm,
        });
        this.hooks.onPathRenamed(untitledNorm, fileNorm);
        this.hooks.onOverwritten(fileNorm, authorPeerId);
        this.hooks.bridge.onFileSaved(fileNorm, content);
        this.hooks.onFileSaved(fileNorm, content);
        if (!existedOnDisk) {
            await this.refreshWorkspace();
        }
        return { path: fileNorm, savedContent: content };
    }

    /** Writes a file for `authorPeerId`, the author of what it changes in an open doc. */
    async writeFileContent(
        relativePath: string,
        rawContent: string,
        authorPeerId: string,
    ): Promise<{ path: string; savedContent: string }> {
        return this.moves.write(normalizeRelativePath(relativePath), (file) =>
            this.writeContent(file, normalizeLf(rawContent), authorPeerId),
        );
    }

    private async writeContent(
        normalized: string,
        content: string,
        authorPeerId: string,
    ): Promise<{ path: string; savedContent: string }> {
        const absPath = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            normalized,
        );
        const existedOnDisk = fs.existsSync(absPath);
        await writeDiskFromEditor(absPath, content, this.hooks.bridge);
        if (this.hooks.docs.has(normalized)) {
            this.hooks.docs.syncFromDisk(normalized, content, authorPeerId);
        } else {
            this.hooks.docs.ensureDoc(normalized, content);
            this.hooks.docs.markSaved(normalized, content);
        }
        this.hooks.bridge.onFileSaved(normalized, content);
        this.hooks.onFileSaved(normalized, content);
        if (!existedOnDisk) {
            await this.refreshWorkspace();
        }
        return { path: normalized, savedContent: content };
    }

    async createFolder(relativePath: string): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const absPath = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            normalized,
        );
        await fsp.mkdir(absPath, { recursive: true });
        await this.refreshWorkspace();
        return { path: normalized };
    }

    async renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        const oldNorm = normalizeRelativePath(oldPath);
        const newNorm = normalizeRelativePath(newPath);
        const absOld = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            oldNorm,
        );
        const absNew = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            newNorm,
        );
        this.fsMutationGen++;
        await this.moves.move(oldNorm, newNorm, async () => {
            await moveEntry(absOld, absNew);
            this.hooks.docs.rename(oldNorm, newNorm);
            this.hooks.bridge.onPathRenamed?.({
                newPath: newNorm,
                oldPath: oldNorm,
            });
            this.hooks.onPathRenamed(oldNorm, newNorm);
        });
        await this.refreshWorkspace();
        return { newPath: newNorm, oldPath: oldNorm };
    }

    async deletePath(relativePath: string): Promise<void> {
        const normalized = normalizeRelativePath(relativePath);
        const absPath = resolveInsideWorkspace(
            this.hooks.workspaceRoot,
            normalized,
        );
        this.fsMutationGen++;
        await deleteWorkspacePath(absPath, this.hooks.bridge);
        this.hooks.docs.delete(normalized);
        this.hooks.bridge.onPathDeleted?.({ path: normalized });
        this.hooks.onPathDeleted(normalized);
        await this.refreshWorkspace();
    }
}
