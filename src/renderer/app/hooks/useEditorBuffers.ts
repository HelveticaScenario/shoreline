import { useEffect, useReducer, useState } from 'react';
import {
    isGuestSession,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import type { QuoteStyle } from '../../../shared/ipcTypes';
import { requote } from '../../../lang/requote';
import { findBuffer } from '../bufferList';
import { bufferReducer, initialBufferState } from '../bufferState';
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
}

export function useEditorBuffers({
    workspaceRoot,
    refreshFileTree,
    onFileSaved,
    quotes,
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

    useEffect(() => {
        // Never persist ephemeral Guest session mirror buffers to localStorage.
        const toPersist = isGuestSession()
            ? buffers.filter(
                  (b) =>
                      b.kind !== 'file' ||
                      toSessionBufferPath(b.filePath) === null,
              )
            : buffers;
        saveUnsavedBuffers(toPersist);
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
    });

    const applyRemoteContent = (filePath: string, content: string) =>
        dispatch({ bufferId: filePath, content, type: 'remoteEdit' });

    const markRemoteFileSaved = (filePath: string, savedContent: string) =>
        dispatch({ filePath, savedContent, type: 'fileSaved' });

    const closeAllFiles = () => dispatch({ type: 'closeAllFiles' });

    const applyRemotePathRenamed = (oldPath: string, newPath: string) => {
        const prefix = `${oldPath}/`;
        for (const buf of buffers) {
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

    const applyRemotePathDeleted = (filePath: string) =>
        dispatch({ filePath, type: 'remotePathDeleted' });

    return {
        ...saving,
        ...files,
        ...tabs,
        activeBufferId,
        applyRemoteContent,
        applyRemotePathDeleted,
        applyRemotePathRenamed,
        buffers,
        closeAllFiles,
        markRemoteFileSaved,
        patchCode,
        viewStates,
    };
}
