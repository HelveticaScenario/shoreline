import { useEffect, useEffectEvent } from 'react';
import electronAPI from '../../electronAPI';
import { isManagedByHost } from '../../session/sessionBridge';
import type { FileBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
import { getBufferId } from '../buffers';
import type { useEditorBuffers } from './useEditorBuffers';

type Buffers = ReturnType<typeof useEditorBuffers>;

/**
 * The file commands as the UI runs them: each reports its failure through
 * `showError` and never rejects.
 */
export function useFileActions({
    files,
    chooseWorkspace,
    ensureKeybindingsFile,
    onPathRenamed,
    showError,
    showNotice,
}: {
    files: Buffers;
    /** Asks for a folder and opens it; returns whether one was chosen. */
    chooseWorkspace: () => Promise<boolean>;
    /** Resolves to the keybindings file's path, creating the file if needed. */
    ensureKeybindingsFile: () => Promise<string>;
    /** Called as the buffers of a renamed or moved entry follow it, with its
     *  absolute paths. */
    onPathRenamed: (oldPath: string, newPath: string) => void;
    showError: (message: string) => void;
    /** Tells the user something that is not an error, for a moment. */
    showNotice: (message: string) => void;
}) {
    /** Run `action`, reporting a failure as `fallback` when the error has
     *  no message of its own. */
    const guarded = async (
        action: () => Promise<unknown>,
        fallback: string,
    ) => {
        try {
            await action();
        } catch (err) {
            showError(getErrorMessage(err, fallback));
        }
    };

    const save = async (id?: string) => {
        if (isManagedByHost(id || files.activeBufferId)) {
            showNotice('Only the host can save files in this session');
            return;
        }
        await guarded(() => files.saveFile(id), 'Failed to save file');
    };
    const rename = (target?: string, inTree?: boolean) =>
        guarded(
            () => files.renameFile(target, inTree),
            'Failed to rename file',
        );
    const remove = (target?: string) =>
        guarded(() => files.deleteFile(target), 'Failed to delete file');

    const open = async (relPath: string, options?: { preview?: boolean }) => {
        try {
            await files.openFile(relPath, options);
        } catch {
            showError(`Failed to open file: ${relPath}`);
        }
    };

    const commitRename = (oldPath: string, newName: string) =>
        guarded(
            () => files.handleRenameCommit(oldPath, newName, onPathRenamed),
            'Failed to rename file',
        );

    const move = (fromPath: string, toPath: string) =>
        guarded(
            () => files.moveEntry(fromPath, toPath, onPathRenamed),
            'Failed to move file',
        );

    /** Open the keybindings file as a buffer; saving it reloads the keymap. */
    const openKeybindings = () =>
        guarded(
            async () => files.openAbsoluteFile(await ensureKeybindingsFile()),
            'Failed to open keybindings',
        );

    /**
     * Prompt to save or discard dirty file buffers before replacing the
     * workspace. A guest is not asked about the host's files, whose edits stay
     * with the host. Returns the files to discard, or null if the user
     * cancelled or a save failed.
     */
    const askAboutDirtyFiles = async (): Promise<string[] | null> => {
        const dirty = files.buffers.filter(
            (b): b is FileBuffer =>
                b.kind === 'file' && b.dirty && !isManagedByHost(b.filePath),
        );
        if (dirty.length === 0) {
            return [];
        }
        const response = await electronAPI.showUnsavedChangesDialog(
            dirty.map((b) => b.filePath).join(', '),
        );
        if (response === 2) {
            // Cancel
            return null;
        }
        if (response === 0) {
            // Save
            for (const buffer of dirty) {
                try {
                    const saved = await files.saveFile(getBufferId(buffer));
                    if (saved === undefined) {
                        return null;
                    }
                } catch (err) {
                    showError(getErrorMessage(err, 'Failed to save file'));
                    return null;
                }
            }
            return [];
        }
        return dirty.map((b) => b.filePath);
    };

    /** Settles the dirty files, and returns whether the workspace may go. */
    const settleDirtyFiles = async (): Promise<boolean> => {
        const discarded = await askAboutDirtyFiles();
        if (discarded === null) {
            return false;
        }
        if (discarded.length > 0) {
            files.discardUnsavedFiles(discarded);
        }
        return true;
    };

    /**
     * Switch workspace folder, first settling the open files' unsaved
     * changes with the user. A file that fails to save or hits a save
     * conflict keeps the current workspace open, and files whose changes are
     * to go keep them until a folder is chosen.
     */
    const settleAndSwitchWorkspace = async () => {
        const discarded = await askAboutDirtyFiles();
        if (discarded !== null && (await chooseWorkspace())) {
            files.discardUnsavedFiles(discarded);
        }
    };
    const switchWorkspace = () =>
        guarded(settleAndSwitchWorkspace, 'Failed to switch workspace');

    const onContextMenuCommand = useEffectEvent(
        (
            action: Parameters<
                Parameters<typeof electronAPI.onContextMenuCommand>[0]
            >[0],
        ) => {
            switch (action.command) {
                case 'save':
                    void save(action.bufferId);
                    break;
                case 'rename':
                    void rename(
                        action.path || action.bufferId,
                        action.isWorkspaceFile,
                    );
                    break;
                case 'delete':
                    void remove(action.path || action.bufferId);
                    break;
            }
        },
    );
    useEffect(
        () => electronAPI.onContextMenuCommand((a) => onContextMenuCommand(a)),
        [],
    );

    return {
        commitRename,
        move,
        open,
        openKeybindings,
        remove,
        save,
        settleDirtyFiles,
        switchWorkspace,
    };
}
