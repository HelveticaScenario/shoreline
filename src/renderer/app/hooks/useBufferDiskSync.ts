import { useEffect, type Dispatch } from 'react';
import { songPathFor } from '../../../shared/song/songPaths';
import electronAPI from '../../electronAPI';
import { useOpenSongPanes } from '../../song/songPaneStore';
import type { EditorBuffer } from '../../types/editor';
import type { BufferAction } from '../bufferState';

/**
 * Keeps file buffers in step with their files: open files, and the song
 * scripts of open song panes, are watched for external changes, and buffers
 * restored from storage are compared against their files as they are on
 * startup.
 */
export function useBufferDiskSync(
    buffers: EditorBuffer[],
    restoredBuffers: EditorBuffer[],
    dispatch: Dispatch<BufferAction>,
) {
    const songPanes = useOpenSongPanes();
    const watchedPathsKey = JSON.stringify(
        [
            ...buffers.flatMap((b) => (b.kind === 'file' ? [b.filePath] : [])),
            ...[...songPanes].flatMap((patch) => songPathFor(patch) ?? []),
        ].sort(),
    );
    useEffect(() => {
        electronAPI.filesystem
            .watchOpenFiles(JSON.parse(watchedPathsKey) as string[])
            .catch((error: unknown) =>
                console.error('Failed to watch open files:', error),
            );
    }, [watchedPathsKey]);

    useEffect(
        () =>
            electronAPI.filesystem.onFileChanged(({ filePath, content }) =>
                dispatch({ content, filePath, type: 'diskChanged' }),
            ),
        [dispatch],
    );

    useEffect(() => {
        for (const buffer of restoredBuffers) {
            if (buffer.kind !== 'file') {
                continue;
            }
            const { filePath, savedContent } = buffer;
            electronAPI.filesystem
                .readFile(filePath)
                .then((diskContent) =>
                    dispatch({
                        baseline: savedContent,
                        diskContent,
                        filePath,
                        type: 'restoredFileRead',
                    }),
                )
                .catch(() => {
                    // A missing or unreadable file keeps the buffer dirty.
                });
        }
    }, [restoredBuffers, dispatch]);
}
