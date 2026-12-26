import type { EditorBuffer } from '../types/editor';
import {
    findBuffer,
    findFileBuffer,
    nextUntitledId,
    withUntitledSavedAs,
} from './bufferList';
import type { BufferState } from './bufferState';
import { remapPath } from './remapPath';

/**
 * `state` after `oldPath` moved to `newPath`, a folder taking the buffers of
 * the files inside it along. An untitled buffer named `oldPath` was saved as
 * `newPath`.
 *
 * A path holds one buffer: one already open where another arrives is the
 * leftover of a file that is gone. It closes, unless it has unsaved edits and
 * `keepReplaced` is set, which keeps them in an untitled buffer.
 */
export const withPathRenamed = (
    state: BufferState,
    oldPath: string,
    newPath: string,
    keepReplaced: boolean,
): BufferState => {
    const untitled = findBuffer(state.buffers, oldPath);
    if (untitled?.kind === 'untitled') {
        return {
            activeBufferId:
                state.activeBufferId === oldPath
                    ? newPath
                    : state.activeBufferId,
            buffers: withUntitledSavedAs(
                state.buffers,
                oldPath,
                newPath,
                untitled.content,
            ),
        };
    }

    const movedTo = new Map<EditorBuffer, string>();
    for (const buffer of state.buffers) {
        if (buffer.kind === 'file') {
            const path = remapPath(buffer.filePath, oldPath, newPath);
            if (path !== buffer.filePath) {
                movedTo.set(buffer, path);
            }
        }
    }
    if (movedTo.size === 0) {
        return state;
    }

    const destinations = new Set(movedTo.values());
    let { buffers, activeBufferId } = state;
    for (const buffer of state.buffers) {
        if (
            buffer.kind !== 'file' ||
            movedTo.has(buffer) ||
            !destinations.has(buffer.filePath)
        ) {
            continue;
        }
        if (!keepReplaced || !buffer.dirty) {
            buffers = buffers.filter((b) => b !== buffer);
            continue;
        }
        const id = nextUntitledId(buffers);
        buffers = buffers.map((b) =>
            b === buffer
                ? { content: b.content, dirty: true, id, kind: 'untitled' }
                : b,
        );
        if (activeBufferId === buffer.filePath) {
            activeBufferId = id;
        }
    }

    const active = findFileBuffer(state.buffers, activeBufferId);
    return {
        activeBufferId: (active && movedTo.get(active)) ?? activeBufferId,
        buffers: buffers.map((b) => {
            const path = movedTo.get(b);
            return b.kind === 'file' && path !== undefined
                ? { ...b, filePath: path }
                : b;
        }),
    };
};
