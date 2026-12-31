import type { EditorBuffer, FileBuffer } from '../types/editor';
import {
    findBuffer,
    findFileBuffer,
    nextUntitledId,
    updateBuffer,
    updateFileBuffer,
    withOpenedBuffer,
    withoutPreview,
} from './bufferList';
import { withPathRenamed, withUntitledSaved } from './bufferRename';
import {
    getBufferId,
    withBufferContent,
    withDiskChange,
    withSavedContent,
} from './buffers';

/**
 * The open buffers and which one the editor shows. `activeBufferId` is a
 * `getBufferId` of one of `buffers`, or undefined when none is shown.
 */
export interface BufferState {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    /** Every change of an open buffer's `getBufferId`, oldest first. The list
     *  starts over when `replaceState` swaps the buffers for others. */
    moves: readonly BufferMove[];
}

/** An open buffer whose `getBufferId` went from `from` to `to`, because its
 *  file moved or it was saved to one. */
export interface BufferMove {
    from: string;
    to: string;
}

export type BufferAction =
    /** Open a file just read from disk and show it. A path that is already
     * open keeps its buffer, as `showFile` would. */
    | { type: 'openFile'; buffer: FileBuffer; keep: boolean }
    /** Open a shared session file tab without overwriting preview tabs or stealing focus unless `activate` is true. */
    | {
          type: 'openRemoteFile';
          buffer: FileBuffer;
          savedContent: string;
          activate: boolean;
      }
    /** Open a shared session untitled tab with a Host-assigned `id`. */
    | {
          type: 'openRemoteUntitled';
          id: string;
          content: string;
          savedContent: string;
          activate: boolean;
      }
    /** Replace the entire open buffer list and active buffer (e.g. Guest enter/leave session). */
    | { type: 'replaceState'; state: Omit<BufferState, 'moves'> }
    /** Show the buffer open on a path; `keep` ends its preview. */
    | { type: 'showFile'; filePath: string; keep: boolean }
    /** Open and show a new untitled buffer holding `content`. */
    | { type: 'createUntitled'; content: string }
    | { type: 'setActive'; bufferId: string }
    /** Replace a buffer's content with what was typed; ends its preview. */
    | { type: 'edit'; bufferId: string | undefined; content: string }
    /** Apply a remote peer's Yjs edit without pinning a preview tab. */
    | { type: 'remoteEdit'; bufferId: string | undefined; content: string }
    /**
     * Give a file buffer the stable id its patch was run under, unless
     * another buffer holds it, so its next run continues that patch.
     */
    | { type: 'adoptId'; filePath: string; id: string }
    /** End a buffer's preview so that opening another leaves it open. */
    | { type: 'keep'; bufferId: string }
    | { type: 'close'; bufferId: string }
    /** Close the buffer of a file removed from disk. */
    | { type: 'deleteFile'; filePath: string }
    /** Carry open buffers along when a file or folder is renamed or moved;
     *  see `withPathRenamed`. */
    | {
          type: 'pathRenamed';
          oldPath: string;
          newPath: string;
          keepReplaced: boolean;
      }
    /** An untitled buffer was written to `filePath` as `savedContent`. */
    | {
          type: 'saveUntitledAs';
          untitledId: string;
          filePath: string;
          savedContent: string;
      }
    /** A file buffer's `savedContent` reached disk. `sourceId`, its stable id,
     *  finds it when its file moved during the save. */
    | {
          type: 'fileSaved';
          filePath: string;
          savedContent: string;
          sourceId?: string;
      }
    /** A file changed on disk outside the editor. */
    | { type: 'diskChanged'; filePath: string; content: string }
    /**
     * The file of a buffer restored from storage was read. `baseline` is the
     * buffer's `savedContent` when the read began; the read is stale once a
     * save or reload has replaced it.
     */
    | {
          type: 'restoredFileRead';
          filePath: string;
          baseline: string | null;
          diskContent: string;
      }
    /** Replace a file buffer's content with what its file holds. */
    | { type: 'revertToDisk'; bufferId: string; diskContent: string }
    /** Close the buffers of `filePaths` with unsaved changes, dropping the changes. */
    | { type: 'discardUnsavedFiles'; filePaths: readonly string[] }
    /** Close open buffers when a remote peer deletes a file or folder. */
    | { type: 'remotePathDeleted'; filePath: string };

export const initialBufferState = (buffers: EditorBuffer[]): BufferState => ({
    activeBufferId: buffers.length > 0 ? getBufferId(buffers[0]) : undefined,
    buffers,
    moves: [],
});

/**
 * `state` without the buffers `isRemoved` picks. When the active buffer is
 * among them, the buffer that followed it becomes active, or the last one
 * left when none followed.
 */
const withoutBuffers = (
    state: BufferState,
    isRemoved: (buffer: EditorBuffer) => boolean,
): BufferState => {
    const buffers = state.buffers.filter((b) => !isRemoved(b));
    if (buffers.length === state.buffers.length) {
        return state;
    }
    const activeIndex = state.buffers.findIndex(
        (b) => getBufferId(b) === state.activeBufferId,
    );
    if (activeIndex === -1 || !isRemoved(state.buffers[activeIndex])) {
        return { ...state, buffers };
    }
    if (buffers.length === 0) {
        return { ...state, activeBufferId: undefined, buffers };
    }
    const keptBefore = state.buffers
        .slice(0, activeIndex)
        .filter((b) => !isRemoved(b)).length;
    const next = buffers[Math.min(keptBefore, buffers.length - 1)];
    return { ...state, activeBufferId: getBufferId(next), buffers };
};

const showFile = (
    state: BufferState,
    filePath: string,
    keep: boolean,
): BufferState => {
    if (!findFileBuffer(state.buffers, filePath)) {
        return state;
    }
    return {
        ...state,
        activeBufferId: filePath,
        buffers: keep
            ? updateFileBuffer(state.buffers, filePath, withoutPreview)
            : state.buffers,
    };
};

export const bufferReducer = (
    state: BufferState,
    action: BufferAction,
): BufferState => {
    const { buffers, activeBufferId } = state;
    switch (action.type) {
        case 'openFile': {
            const { filePath } = action.buffer;
            if (findFileBuffer(buffers, filePath)) {
                return showFile(state, filePath, action.keep);
            }
            return {
                ...state,
                activeBufferId: filePath,
                buffers: withOpenedBuffer(buffers, action.buffer),
            };
        }
        case 'openRemoteFile': {
            const { filePath } = action.buffer;
            if (findFileBuffer(buffers, filePath)) {
                return action.activate
                    ? { ...state, activeBufferId: filePath }
                    : state;
            }
            const nextBuf: FileBuffer = {
                ...action.buffer,
                dirty: action.buffer.content !== action.savedContent,
                isPreview: false,
                savedContent: action.savedContent,
            };
            return {
                ...state,
                activeBufferId:
                    action.activate || !activeBufferId
                        ? filePath
                        : activeBufferId,
                buffers: [...buffers, nextBuf],
            };
        }
        case 'openRemoteUntitled': {
            if (findBuffer(buffers, action.id)) {
                return action.activate
                    ? { ...state, activeBufferId: action.id }
                    : state;
            }
            return {
                ...state,
                activeBufferId:
                    action.activate || !activeBufferId
                        ? action.id
                        : activeBufferId,
                buffers: [
                    ...buffers,
                    {
                        content: action.content,
                        dirty: action.content !== action.savedContent,
                        id: action.id,
                        kind: 'untitled',
                    },
                ],
            };
        }
        case 'replaceState':
            return { ...action.state, moves: [] };
        case 'showFile':
            return showFile(state, action.filePath, action.keep);
        case 'createUntitled': {
            const id = nextUntitledId(buffers);
            return {
                ...state,
                activeBufferId: id,
                buffers: [
                    ...buffers,
                    {
                        content: action.content,
                        dirty: false,
                        id,
                        kind: 'untitled',
                    },
                ],
            };
        }
        case 'setActive':
            return findBuffer(buffers, action.bufferId)
                ? { ...state, activeBufferId: action.bufferId }
                : state;
        case 'edit':
            return {
                ...state,
                buffers: updateBuffer(buffers, action.bufferId, (b) =>
                    withoutPreview(withBufferContent(b, action.content)),
                ),
            };
        case 'remoteEdit':
            return {
                ...state,
                buffers: updateBuffer(buffers, action.bufferId, (b) =>
                    b.content === action.content
                        ? b
                        : withBufferContent(b, action.content),
                ),
            };
        case 'adoptId':
            return buffers.some((b) => b.id === action.id)
                ? state
                : {
                      ...state,
                      buffers: updateFileBuffer(
                          buffers,
                          action.filePath,
                          (b) => ({ ...b, id: action.id }),
                      ),
                  };
        case 'keep':
            return {
                ...state,
                buffers: updateBuffer(buffers, action.bufferId, withoutPreview),
            };
        case 'close':
            return withoutBuffers(
                state,
                (b) => getBufferId(b) === action.bufferId,
            );
        case 'deleteFile':
            return withoutBuffers(
                state,
                (b) => b.kind === 'file' && b.filePath === action.filePath,
            );
        case 'pathRenamed':
            return withPathRenamed(
                state,
                action.oldPath,
                action.newPath,
                action.keepReplaced,
            );
        case 'saveUntitledAs':
            return findBuffer(buffers, action.untitledId)
                ? withUntitledSaved(
                      state,
                      action.untitledId,
                      action.filePath,
                      action.savedContent,
                  )
                : state;
        case 'fileSaved': {
            // Two files saved from session tabs of the same number share an
            // id, which then says nothing about which was saved.
            const [saved, ...others] = buffers.filter(
                (b) => b.id === action.sourceId,
            );
            const filePath =
                saved?.kind === 'file' && others.length === 0
                    ? saved.filePath
                    : action.filePath;
            return {
                ...state,
                buffers: updateFileBuffer(buffers, filePath, (b) =>
                    withSavedContent(b, action.savedContent),
                ),
            };
        }
        case 'diskChanged':
            return {
                ...state,
                buffers: updateFileBuffer(buffers, action.filePath, (b) =>
                    withDiskChange(b, action.content),
                ),
            };
        case 'restoredFileRead':
            // A buffer whose baseline is unknown adopts the disk content as
            // its baseline; one with a baseline treats the disk content like
            // an external change, so edits made against an older file still
            // conflict on save.
            return {
                ...state,
                buffers: updateFileBuffer(buffers, action.filePath, (b) => {
                    if (b.savedContent !== action.baseline) {
                        return b;
                    }
                    return b.savedContent === null
                        ? withSavedContent(b, action.diskContent)
                        : withDiskChange(b, action.diskContent);
                }),
            };
        case 'revertToDisk':
            return {
                ...state,
                buffers: updateBuffer(buffers, action.bufferId, (b) =>
                    b.kind === 'file'
                        ? withSavedContent(
                              { ...b, content: action.diskContent },
                              action.diskContent,
                          )
                        : b,
                ),
            };
        case 'discardUnsavedFiles':
            return withoutBuffers(
                state,
                (b) =>
                    b.kind === 'file' &&
                    b.dirty &&
                    action.filePaths.includes(b.filePath),
            );
        case 'remotePathDeleted': {
            const prefix = `${action.filePath}/`;
            return withoutBuffers(
                state,
                (b) =>
                    b.kind === 'file' &&
                    (b.filePath === action.filePath ||
                        b.filePath.startsWith(prefix)),
            );
        }
    }
};
