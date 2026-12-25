import { useEffect, useReducer, useRef, useState } from 'react';
import { isGuestSession } from '../../session/sessionBridge';
import type { QuoteStyle } from '../../../shared/ipcTypes';
import { requote } from '../../../lang/requote';
import { findBuffer, newFileBuffer } from '../bufferList';
import {
    bufferReducer,
    initialBufferState,
    type BufferState,
} from '../bufferState';
import {
    DEFAULT_PATCH,
    readUnsavedBuffers,
    saveUnsavedBuffers,
} from '../buffers';
import { createEditorViewStates } from '../editorViewStates';
import { useBufferDiskSync } from './useBufferDiskSync';
import { useBufferSaving } from './useBufferSaving';
import { useBufferTabs } from './useBufferTabs';
import { useFileRenameDelete } from './useFileRenameDelete';

interface UseEditorBuffersParams {
    workspaceRoot: string | null;
    refreshFileTree: () => Promise<void>;
    /** Called with the absolute path after a buffer is successfully saved. */
    onFileSaved?: (filePath: string) => void;
    /** The quote style a new untitled buffer's patch is written in. */
    quotes: QuoteStyle;
    showError: (message: string) => void;
    /** Tells the user something that is not an error, for a moment. */
    showNotice: (message: string) => void;
}

export function useEditorBuffers({
    workspaceRoot,
    refreshFileTree,
    onFileSaved,
    quotes,
    showError,
    showNotice,
}: UseEditorBuffersParams) {
    const defaultPatch = requote(DEFAULT_PATCH, quotes);
    const [restoredBuffers] = useState(readUnsavedBuffers);
    const [{ buffers, activeBufferId }, dispatch] = useReducer(
        bufferReducer,
        restoredBuffers,
        initialBufferState,
    );

    const patchCode =
        findBuffer(buffers, activeBufferId)?.content ?? defaultPatch;

    const preGuestStateRef = useRef<BufferState | null>(null);

    useEffect(() => {
        // Never persist ephemeral Guest session tabs (files or shared untitled buffers) to localStorage.
        if (isGuestSession()) {
            return;
        }
        saveUnsavedBuffers(buffers);
    }, [buffers]);

    const [viewStates] = useState(createEditorViewStates);
    const untitledIdsKey = JSON.stringify(
        buffers.flatMap((b) => (b.kind === 'untitled' ? [b.id] : [])),
    );
    useEffect(() => {
        viewStates.setOpenUntitled(JSON.parse(untitledIdsKey) as string[]);
    }, [untitledIdsKey, viewStates]);

    useBufferDiskSync(buffers, restoredBuffers, dispatch);

    const shared = { activeBufferId, buffers, dispatch, workspaceRoot };
    const saving = useBufferSaving({
        ...shared,
        onFileSaved,
        refreshFileTree,
        viewStates,
    });
    const files = useFileRenameDelete({
        ...shared,
        refreshFileTree,
        viewStates,
    });
    const tabs = useBufferTabs({
        ...shared,
        defaultPatch,
        saveFile: saving.saveFile,
        showError,
        showNotice,
    });

    const applyRemoteContent = (filePath: string, content: string) =>
        dispatch({ bufferId: filePath, content, type: 'remoteEdit' });

    const markRemoteFileSaved = (filePath: string, savedContent: string) =>
        dispatch({ filePath, savedContent, type: 'fileSaved' });

    const enterGuestSession = () => {
        if (!preGuestStateRef.current) {
            preGuestStateRef.current = { activeBufferId, buffers };
        }
        dispatch({
            state: { activeBufferId: undefined, buffers: [] },
            type: 'replaceState',
        });
    };

    const leaveGuestSession = () => {
        const saved = preGuestStateRef.current;
        preGuestStateRef.current = null;
        if (saved) {
            dispatch({ state: saved, type: 'replaceState' });
        } else {
            dispatch({
                state: { activeBufferId: undefined, buffers: [] },
                type: 'replaceState',
            });
        }
    };

    const openRemoteFile = (
        filePath: string,
        content: string,
        savedContent: string,
        activate: boolean,
    ) =>
        dispatch({
            activate,
            buffer: newFileBuffer(filePath, content, false),
            savedContent,
            type: 'openRemoteFile',
        });

    const openRemoteUntitled = (
        id: string,
        content: string,
        savedContent: string,
        activate: boolean,
    ) =>
        dispatch({
            activate,
            content,
            id,
            savedContent,
            type: 'openRemoteUntitled',
        });

    const closeRemoteBuffer = (bufferId: string) =>
        dispatch({ bufferId, type: 'close' });

    const applyRemotePathRenamed = (oldPath: string, newPath: string) => {
        const prefix = `${oldPath}/`;
        for (const buf of buffers) {
            if (buf.kind === 'untitled' && buf.id === oldPath) {
                viewStates.move(oldPath, newPath);
                continue;
            }
            if (buf.kind !== 'file') {
                continue;
            }
            if (buf.filePath === oldPath) {
                viewStates.move(oldPath, newPath);
            } else if (buf.filePath.startsWith(prefix)) {
                viewStates.move(
                    buf.filePath,
                    `${newPath}${buf.filePath.slice(oldPath.length)}`,
                );
            }
        }
        dispatch({ newPath, oldPath, type: 'remotePathRenamed' });
    };

    const adoptBufferId = (filePath: string, id: string) =>
        dispatch({ filePath, id, type: 'adoptId' });

    const applyRemotePathDeleted = (filePath: string) =>
        dispatch({ filePath, type: 'remotePathDeleted' });

    return {
        ...saving,
        ...files,
        ...tabs,
        activeBufferId,
        adoptBufferId,
        applyRemoteContent,
        applyRemotePathDeleted,
        applyRemotePathRenamed,
        buffers,
        closeRemoteBuffer,
        enterGuestSession,
        leaveGuestSession,
        markRemoteFileSaved,
        openRemoteFile,
        openRemoteUntitled,
        patchCode,
        viewStates,
    };
}
