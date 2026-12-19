import { toSessionRelativePath } from '../../shared/sessionPaths';
import { getBufferId } from '../app/buffers';
import type { EditorBuffer } from '../types/editor';
import type { HistoryTarget } from './useHistory';

/** Whose history the panel shows for the active buffer. */
export function historyTargetOf(
    buffers: readonly EditorBuffer[],
    activeBufferId: string | undefined,
    workspaceRoot: string | null,
): HistoryTarget {
    const buffer = buffers.find((b) => getBufferId(b) === activeBufferId);
    if (!buffer) {
        return { kind: 'none' };
    }
    if (buffer.kind === 'untitled') {
        return { kind: 'untitled' };
    }
    return toSessionRelativePath(workspaceRoot, buffer.filePath) === null
        ? { kind: 'outside' }
        : { filePath: buffer.filePath, kind: 'file' };
}
