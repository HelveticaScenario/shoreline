import { useState, type Dispatch } from 'react';
import electronAPI from '../../electronAPI';
import { isSharedFile } from '../../session/sessionBridge';
import type { EditorBuffer } from '../../types/editor';
import { fsError } from '../../utils/errorUtils';
import { resolveFileTarget } from '../bufferList';
import type { BufferAction } from '../bufferState';
import { renamedFilePath, toAbsoluteWorkspacePath } from '../buffers';
import type { EditorViewStates } from '../editorViewStates';

interface UseFileRenameDeleteParams {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    dispatch: Dispatch<BufferAction>;
    workspaceRoot: string | null;
    refreshFileTree: () => Promise<void>;
    viewStates: EditorViewStates;
}

/** A rename in progress: the entry's absolute path, and whether the workspace
 *  tree or the open editors list shows its name field. */
export interface RenamingEntry {
    path: string;
    inTree: boolean;
}

/** The absolute paths of an entry whose new name is on its way to the disk
 *  and the file tree. */
export interface RenamedEntry {
    path: string;
    newPath: string;
}

/** Told the absolute paths of an entry whose buffers follow it. */
type OnCarried = (oldPath: string, newPath: string) => void;

/** Renaming, moving and deleting files on disk, carrying their open buffers along. */
export function useFileRenameDelete({
    buffers,
    activeBufferId,
    dispatch,
    workspaceRoot,
    refreshFileTree,
    viewStates,
}: UseFileRenameDeleteParams) {
    const [renaming, setRenaming] = useState<RenamingEntry | null>(null);
    const [renamed, setRenamed] = useState<RenamedEntry | null>(null);

    const fileTarget = (targetIdOrPath: string | undefined) =>
        resolveFileTarget(
            buffers,
            activeBufferId,
            workspaceRoot,
            targetIdOrPath,
        );

    /** Shows the name field of a file or folder, in the workspace tree when
     *  `inTree` is set. */
    const renameFile = async (targetIdOrPath?: string, inTree = false) => {
        const path = fileTarget(targetIdOrPath);
        if (path) {
            setRenaming({ inTree, path });
        }
    };

    const cancelRename = () => setRenaming(null);

    /**
     * Points the buffers and view states of `oldPath`, or of any file inside
     * it, at `newPath`. An unsaved buffer left open on a path something moves
     * onto stays open as an untitled one if `keepReplaced` is set.
     */
    const applyPathRenamed = (
        oldPath: string,
        newPath: string,
        keepReplaced: boolean,
    ) => {
        viewStates.move(oldPath, newPath);
        dispatch({ keepReplaced, newPath, oldPath, type: 'pathRenamed' });
    };

    /** Carries the buffers of an entry just moved on disk, unless the session
     *  did the move: its own notice carries them in every window. */
    const carryBuffers = (
        oldPath: string,
        newPath: string,
        onCarried: OnCarried | undefined,
    ) => {
        if (isSharedFile(oldPath) && isSharedFile(newPath)) {
            return;
        }
        onCarried?.(oldPath, newPath);
        applyPathRenamed(oldPath, newPath, true);
    };

    const handleRenameCommit = async (
        oldPath: string,
        newName: string,
        onCarried?: OnCarried,
    ) => {
        setRenaming(null);
        const newPath = renamedFilePath(oldPath, newName);
        if (!newPath) {
            return;
        }

        const entry = { newPath, path: oldPath };
        setRenamed(entry);
        const land = async () => {
            const result = await electronAPI.filesystem.renameFile(
                oldPath,
                newPath,
            );
            if (!result.success) {
                throw fsError(result, 'Failed to rename file');
            }

            carryBuffers(oldPath, newPath, onCarried);
            await refreshFileTree();
        };
        await land().finally(() =>
            setRenamed((latest) => (latest === entry ? null : latest)),
        );
    };

    /** Moves the workspace-relative entry `fromPath` to `toPath`. */
    const moveEntry = async (
        fromPath: string,
        toPath: string,
        onCarried?: OnCarried,
    ) => {
        const oldPath = toAbsoluteWorkspacePath(workspaceRoot, fromPath);
        const newPath = toAbsoluteWorkspacePath(workspaceRoot, toPath);
        const result = await electronAPI.filesystem.moveFile(oldPath, newPath);
        if (!result.success) {
            throw fsError(result, 'Failed to move file');
        }

        carryBuffers(oldPath, newPath, onCarried);
        await refreshFileTree();
    };

    const deleteFile = async (targetIdOrPath?: string) => {
        const filePath = fileTarget(targetIdOrPath);
        if (!filePath) {
            return;
        }

        if (!window.confirm(`Delete ${filePath}?`)) {
            return;
        }

        const result = await electronAPI.filesystem.deleteFile(filePath);
        if (!result.success) {
            throw fsError(result, 'Failed to delete file');
        }

        dispatch({ filePath, type: 'deleteFile' });
        await refreshFileTree();
    };

    return {
        applyPathRenamed,
        cancelRename,
        deleteFile,
        handleRenameCommit,
        moveEntry,
        renameFile,
        renamed,
        renaming,
    };
}
