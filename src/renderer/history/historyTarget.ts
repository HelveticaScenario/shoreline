import { isPatchPath } from '../../shared/patchFiles';
import { getBufferId } from '../app/buffers';
import type { EditorBuffer } from '../types/editor';

/**
 * The patch whose history the panel shows for the active buffer: its file's
 * path, or an untitled buffer's id. Null when the buffer is no patch.
 */
export function historyTargetOf(
    buffers: readonly EditorBuffer[],
    activeBufferId: string | undefined,
): string | null {
    const buffer = buffers.find((b) => getBufferId(b) === activeBufferId);
    return buffer &&
        (buffer.kind === 'untitled' || isPatchPath(buffer.filePath))
        ? getBufferId(buffer)
        : null;
}
