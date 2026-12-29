import { useState, type Dispatch } from 'react';
import {
    fromUntitledSessionPath,
    toUntitledSessionPath,
} from '../../../shared/sessionPaths';
import electronAPI from '../../electronAPI';
import {
    getSessionBridgeState,
    hostedSessionReady,
    isGuestSession,
    isInMultiplayerSession,
    isManagedByHost,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import type { EditorBuffer } from '../../types/editor';
import { findBuffer, findFileBuffer, newFileBuffer } from '../bufferList';
import type { BufferAction } from '../bufferState';
import { formatBufferLabel, toAbsoluteWorkspacePath } from '../buffers';

/**
 * Reads files from disk. Callers asking for a path while a read of it is in
 * flight share that read.
 */
const createFileReader = () => {
    const pending = new Map<string, Promise<string>>();
    return (absPath: string): Promise<string> => {
        let read = pending.get(absPath);
        if (!read) {
            read = electronAPI.filesystem
                .readFile(absPath)
                .finally(() => pending.delete(absPath));
            pending.set(absPath, read);
        }
        return read;
    };
};

/** Drops the history of `bufferId` as it closes, when it is an untitled buffer. */
export function forgetUntitledHistory(bufferId: string): void {
    if (toUntitledSessionPath(bufferId) !== null) {
        void electronAPI.history.untitledClosed(bufferId);
    }
}

interface UseBufferTabsParams {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    dispatch: Dispatch<BufferAction>;
    workspaceRoot: string | null;
    /** The content a new untitled buffer starts with. */
    defaultPatch: string;
    saveFile: (targetId?: string) => Promise<string | undefined>;
}

/** Opening, editing, previewing and closing the buffers shown as tabs. */
export function useBufferTabs({
    buffers,
    activeBufferId,
    dispatch,
    workspaceRoot,
    defaultPatch,
    saveFile,
}: UseBufferTabsParams) {
    const [readFile] = useState(createFileReader);

    const setActiveBufferId = (bufferId: string) =>
        dispatch({ bufferId, type: 'setActive' });

    const handlePatchChange = (value: string) =>
        dispatch({ bufferId: activeBufferId, content: value, type: 'edit' });

    const keepBuffer = (bufferId: string) =>
        dispatch({ bufferId, type: 'keep' });

    /** Show the buffer open on `absPath`, reading the file if none is. */
    const openPath = async (absPath: string, preview: boolean | undefined) => {
        const ready = hostedSessionReady();
        if (ready) {
            await ready;
        }
        const keep = preview === false;
        const sessionRel = isInMultiplayerSession()
            ? toSessionBufferPath(absPath)
            : null;
        const notifyShared = () => {
            if (!sessionRel) {
                return;
            }
            void electronAPI.session
                .openSharedEditor(sessionRel)
                .catch(() => {});
        };
        if (findFileBuffer(buffers, absPath)) {
            dispatch({ filePath: absPath, keep, type: 'showFile' });
            notifyShared();
            return;
        }
        if (sessionRel) {
            const loaded = await electronAPI.session.openFile(sessionRel);
            // The Host lists the editor before its tab appears: a snapshot
            // whose shared editors lack an open session tab closes that tab.
            await electronAPI.session.openSharedEditor(sessionRel);
            dispatch({
                activate: true,
                buffer: newFileBuffer(
                    absPath,
                    loaded.content,
                    preview ?? false,
                ),
                savedContent: loaded.savedContent,
                type: 'openRemoteFile',
            });
            return;
        }
        const content = await readFile(absPath);
        dispatch({
            buffer: newFileBuffer(absPath, content, preview ?? false),
            keep,
            type: 'openFile',
        });
    };

    const openFile = async (
        relPath: string,
        options?: { preview?: boolean },
    ) => {
        if (!workspaceRoot) {
            throw new Error('No workspace open');
        }
        await openPath(
            toAbsoluteWorkspacePath(workspaceRoot, relPath),
            options?.preview,
        );
    };

    // Opens a file outside the workspace, such as the user keybindings.json
    // in userData, which has no workspace-relative path.
    const openAbsoluteFile = (absPath: string) => openPath(absPath, undefined);

    const createUntitledFile = () => {
        const ready = hostedSessionReady();
        if (ready) {
            void ready.then(createUntitledFile);
            return;
        }
        if (!isInMultiplayerSession()) {
            dispatch({ content: defaultPatch, type: 'createUntitled' });
            return;
        }
        void electronAPI.session
            .createUntitled(defaultPatch)
            .then(({ path }) => {
                const id = fromUntitledSessionPath(path);
                if (!id) {
                    return;
                }
                dispatch({
                    activate: true,
                    content: defaultPatch,
                    id,
                    type: 'openRemoteUntitled',
                });
            })
            .catch(() => {
                dispatch({ content: defaultPatch, type: 'createUntitled' });
            });
    };

    /**
     * Whether closing a guest's shared `buffer` gives up work. An untitled one
     * may hold what others typed before this guest joined, which `dirty` misses.
     */
    const holdsUnsavedWork = (buffer: EditorBuffer) =>
        buffer.kind === 'file'
            ? buffer.dirty
            : buffer.content.trim() !== '' && buffer.content !== defaultPatch;

    const confirmSharedClose = (buffer: EditorBuffer) =>
        electronAPI.showCloseSharedDialog(
            buffer.kind === 'file'
                ? (toSessionBufferPath(buffer.filePath) ?? buffer.filePath)
                : buffer.id,
            buffer.kind,
        );

    const closeBuffer = async (bufferId: string) => {
        const finishClose = (idToClose: string) => {
            dispatch({ bufferId: idToClose, type: 'close' });
            forgetUntitledHistory(idToClose);
            if (!isInMultiplayerSession()) {
                return;
            }
            const rel = toSessionBufferPath(idToClose);
            if (!rel) {
                return;
            }
            void electronAPI.session.closeSharedEditor(rel).catch(() => {});
        };
        const buffer = findBuffer(buffers, bufferId);
        if (!buffer) {
            return;
        }
        if (isManagedByHost(bufferId)) {
            if (!holdsUnsavedWork(buffer)) {
                finishClose(bufferId);
                return;
            }
            const asked = getSessionBridgeState().snapshot;
            const confirmed = await confirmSharedClose(buffer);
            // Outside this session the same id can name another buffer, such
            // as an untitled one of the guest's own.
            const { roomCode, selfId } = getSessionBridgeState().snapshot;
            if (
                confirmed &&
                isManagedByHost(bufferId) &&
                roomCode === asked.roomCode &&
                selfId === asked.selfId
            ) {
                finishClose(bufferId);
            }
            return;
        }
        if (!buffer.dirty) {
            finishClose(bufferId);
            return;
        }

        const asGuest = isGuestSession();
        const response = await electronAPI.showUnsavedChangesDialog(
            formatBufferLabel(buffer),
        );
        // A guest's own untitled buffers and the host's share ids, and
        // joining or leaving a session swaps the one for the other.
        if (response === 2 || isGuestSession() !== asGuest) {
            return;
        }
        if (response !== 0) {
            finishClose(bufferId);
            return;
        }

        try {
            // Saving an untitled buffer changes its id to the chosen file
            // path; close under the post-save id. A cancelled save dialog
            // aborts the close so the unsaved content is not discarded.
            const savedId = await saveFile(bufferId);
            if (savedId !== undefined) {
                finishClose(savedId);
            }
        } catch (error) {
            // A failed save aborts the close: the content never reached
            // disk, so the buffer must stay open.
            console.error('Error saving file:', error);
        }
    };

    const discardUnsavedFiles = (filePaths: readonly string[]) =>
        dispatch({ filePaths, type: 'discardUnsavedFiles' });

    return {
        closeBuffer,
        createUntitledFile,
        discardUnsavedFiles,
        handlePatchChange,
        keepBuffer,
        openAbsoluteFile,
        openFile,
        setActiveBufferId,
    };
}
