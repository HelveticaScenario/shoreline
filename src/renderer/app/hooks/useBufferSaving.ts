import { useState, type Dispatch } from 'react';
import { PATCH_EXTENSION } from '../../../shared/patchFiles';
import { isSessionUntitledPath } from '../../../shared/sessionPaths';
import electronAPI from '../../electronAPI';
import {
    isGuestSession,
    isInMultiplayerSession,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import { starPatch } from '../../history/starPatch';
import type { EditorBuffer, FileBuffer } from '../../types/editor';
import { fsError } from '../../utils/errorUtils';
import { findBuffer } from '../bufferList';
import type { BufferAction } from '../bufferState';
import {
    getBufferId,
    normalizeFileName,
    toAbsoluteWorkspacePath,
} from '../buffers';
import type { EditorViewStates } from '../editorViewStates';

const SAVE_FAILED = 'Failed to save file';

interface UseBufferSavingParams {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    dispatch: Dispatch<BufferAction>;
    workspaceRoot: string | null;
    refreshFileTree: () => Promise<void>;
    onFileSaved?: (filePath: string) => void;
    viewStates: EditorViewStates;
}

/** Writing buffers to disk, which stars what they play, and the conflict a refused write leaves open. */
export function useBufferSaving({
    buffers,
    activeBufferId,
    dispatch,
    workspaceRoot,
    refreshFileTree,
    onFileSaved,
    viewStates,
}: UseBufferSavingParams) {
    /** A save refused because the file changed on disk since it was read. */
    const [saveConflict, setSaveConflict] = useState<{
        bufferId: string;
        filePath: string;
    } | null>(null);

    const saveUntitled = async (buffer: EditorBuffer) => {
        const savedContent = buffer.content;
        const asGuest = isGuestSession();
        const input = await electronAPI.filesystem.showSaveDialog(
            `untitled${PATCH_EXTENSION}`,
        );
        const normalized = input ? normalizeFileName(input) : '';
        // Joining or leaving a session gives the id to another buffer.
        if (!normalized || isGuestSession() !== asGuest) {
            return undefined;
        }

        // The save dialog only ever returns workspace-relative paths.
        const filePath = toAbsoluteWorkspacePath(workspaceRoot, normalized);
        let finalSavedContent = savedContent;
        const untitledRel = isInMultiplayerSession()
            ? toSessionBufferPath(buffer.id)
            : null;
        if (untitledRel && isSessionUntitledPath(untitledRel)) {
            const promoted = await electronAPI.session.promoteUntitled(
                untitledRel,
                normalized,
                savedContent,
            );
            finalSavedContent = promoted.savedContent;
        } else {
            const result = await electronAPI.filesystem.writeFile(
                filePath,
                savedContent,
                undefined,
                buffer.id,
            );
            if (!result.success) {
                throw fsError(result, SAVE_FAILED);
            }
        }

        viewStates.move(buffer.id, filePath);
        dispatch({
            filePath,
            savedContent: finalSavedContent,
            type: 'saveUntitledAs',
            untitledId: buffer.id,
        });
        void starPatch(filePath, savedContent, true);
        await refreshFileTree();
        onFileSaved?.(filePath);
        return filePath;
    };

    const saveToFile = async (
        buffer: FileBuffer,
        overwrite: boolean | undefined,
    ) => {
        const { filePath, content: savedContent } = buffer;
        const inSessionFile =
            isInMultiplayerSession() &&
            toSessionBufferPath(filePath) !== null &&
            !overwrite;
        const result = await electronAPI.filesystem.writeFile(
            filePath,
            savedContent,
            overwrite
                ? undefined
                : (buffer.savedContent ?? (inSessionFile ? '' : undefined)),
        );
        if (result.success) {
            // For multiplayer session files, Host broadcasts `onRemoteFileSaved`
            // with the authoritative merged content that reached disk.
            if (!inSessionFile) {
                dispatch({
                    filePath,
                    savedContent,
                    sourceId: buffer.id,
                    type: 'fileSaved',
                });
            }
            void starPatch(filePath, savedContent, true);
            onFileSaved?.(filePath);
            return filePath;
        }
        if ('conflict' in result) {
            setSaveConflict({ bufferId: getBufferId(buffer), filePath });
            return undefined;
        }
        throw fsError(result, SAVE_FAILED);
    };

    /**
     * Save a buffer to disk. Returns the buffer's id after the save (the
     * absolute file path — saving an untitled buffer changes its id), or
     * undefined when nothing was saved (buffer missing, dialog cancelled, or
     * a save conflict).
     *
     * A file that changed on disk since the buffer last read or wrote it is
     * not overwritten: the save is refused and `saveConflict` is set, unless
     * `overwrite` is passed.
     *
     * Edits can land while the async write is in flight, so the buffer is
     * compared against the snapshot that reached disk, not marked clean.
     */
    const saveFile = async (
        targetId?: string,
        options?: { overwrite?: boolean },
    ): Promise<string | undefined> => {
        const buffer = findBuffer(buffers, targetId || activeBufferId);
        if (!buffer) {
            return undefined;
        }
        return buffer.kind === 'untitled'
            ? saveUntitled(buffer)
            : saveToFile(buffer, options?.overwrite);
    };

    const dismissSaveConflict = () => setSaveConflict(null);

    /** Resolve a save conflict by writing the buffer over the file on disk. */
    const overwriteOnConflict = async (bufferId: string) => {
        setSaveConflict(null);
        await saveFile(bufferId, { overwrite: true });
    };

    /** Resolve a save conflict by replacing the buffer with the disk content. */
    const revertToDiskContent = (bufferId: string, diskContent: string) => {
        setSaveConflict(null);
        dispatch({ bufferId, diskContent, type: 'revertToDisk' });
    };

    return {
        dismissSaveConflict,
        overwriteOnConflict,
        revertToDiskContent,
        saveConflict,
        saveFile,
    };
}
