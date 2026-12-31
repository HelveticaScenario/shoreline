import { useState, type Dispatch } from 'react';
import {
    fromUntitledSessionPath,
    toUntitledSessionPath,
} from '../../../shared/sessionPaths';
import electronAPI from '../../electronAPI';
import {
    activeSessionBufferPath,
    currentSessionKey,
    hostedSessionReady,
    isGuestSession,
} from '../../session/sessionBridge';
import { sessionTabName } from '../../session/sessionNotices';
import type { EditorBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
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
    showError: (message: string) => void;
    /** Tells the user something that is not an error, for a moment. */
    showNotice: (message: string) => void;
}

/** Opening, editing, previewing and closing the buffers shown as tabs. */
export function useBufferTabs({
    buffers,
    activeBufferId,
    dispatch,
    workspaceRoot,
    defaultPatch,
    saveFile,
    showError,
    showNotice,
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
        const sessionRel = activeSessionBufferPath(absPath);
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

    const openUntitled = async () => {
        const ready = hostedSessionReady();
        if (ready) {
            await ready;
        }
        const session = currentSessionKey();
        if (session !== null) {
            let failure: unknown;
            const created = await electronAPI.session
                .createUntitled(defaultPatch)
                .catch((error: unknown) => {
                    failure = error;
                });
            if (currentSessionKey() === session) {
                const id = fromUntitledSessionPath(created?.path);
                if (id) {
                    dispatch({
                        activate: true,
                        content: defaultPatch,
                        id,
                        savedContent: defaultPatch,
                        type: 'openRemoteUntitled',
                    });
                } else {
                    showError(
                        getErrorMessage(failure, 'Failed to open a new patch'),
                    );
                }
                return;
            }
        }
        dispatch({ content: defaultPatch, type: 'createUntitled' });
    };

    const createUntitledFile = () => void openUntitled();

    const closeHere = (bufferId: string) => {
        dispatch({ bufferId, type: 'close' });
        forgetUntitledHistory(bufferId);
    };

    /** Says why a shared tab stays open, unless its `session` has ended. */
    const showCloseError = (
        rel: string,
        session: string | null,
        error: unknown,
    ) => {
        if (currentSessionKey() === session) {
            const reason = getErrorMessage(error, 'unknown error');
            showError(`Failed to close ${sessionTabName(rel)}: ${reason}`);
        }
    };

    /** Asks the host to close a shared tab, which stays open until it has. */
    const requestClose = async (bufferId: string, rel: string) => {
        const session = currentSessionKey();
        const asked = await electronAPI.session
            .requestEditorClose(rel)
            .catch((error: unknown) => {
                showCloseError(rel, session, error);
            });
        if (asked === undefined || currentSessionKey() !== session) {
            return;
        }
        if (asked) {
            showNotice(`Asked the host to close ${sessionTabName(rel)}`);
        } else {
            closeHere(bufferId);
        }
    };

    /**
     * Closes a tab, in a session for everyone; `discard` drops its edits.
     * Without it, a tab a guest has just typed in stays open.
     */
    const finishClose = async (bufferId: string, discard: boolean) => {
        const rel = activeSessionBufferPath(bufferId);
        if (rel) {
            const session = currentSessionKey();
            const closed = await electronAPI.session
                .closeSharedEditor(rel, discard)
                .catch((error: unknown) => {
                    showCloseError(rel, session, error);
                });
            if (closed === false && currentSessionKey() === session) {
                showNotice(
                    `Kept ${sessionTabName(rel)} open: it has new edits`,
                );
            }
            if (!closed) {
                return;
            }
        }
        closeHere(bufferId);
    };

    const discardAndClose = (bufferId: string) => finishClose(bufferId, true);

    const saveAndClose = async (bufferId: string) => {
        const session = currentSessionKey();
        // Saving an untitled buffer changes its id to the chosen file path;
        // close under the post-save id. A failed save or a cancelled save
        // dialog leaves the buffer open, so its content is not lost.
        const savedId = await saveFile(bufferId).catch((error: unknown) =>
            showError(getErrorMessage(error, 'Failed to save file')),
        );
        if (savedId !== undefined && currentSessionKey() === session) {
            await finishClose(savedId, false);
        }
    };

    const closeBuffer = async (bufferId: string) => {
        const buffer = findBuffer(buffers, bufferId);
        if (!buffer) {
            return;
        }
        const rel = activeSessionBufferPath(bufferId);
        if (rel && isGuestSession()) {
            await requestClose(bufferId, rel);
            return;
        }
        if (!buffer.dirty) {
            await finishClose(bufferId, false);
            return;
        }

        const session = currentSessionKey();
        const response = await electronAPI.showUnsavedChangesDialog(
            formatBufferLabel(buffer),
        );
        if (response === 2 || currentSessionKey() !== session) {
            return;
        }
        if (response === 0) {
            await saveAndClose(bufferId);
        } else {
            await discardAndClose(bufferId);
        }
    };

    const discardUnsavedFiles = (filePaths: readonly string[]) =>
        dispatch({ filePaths, type: 'discardUnsavedFiles' });

    return {
        closeBuffer,
        createUntitledFile,
        discardAndClose,
        discardUnsavedFiles,
        handlePatchChange,
        keepBuffer,
        openAbsoluteFile,
        openFile,
        saveAndClose,
        setActiveBufferId,
    };
}
