import { useEffect, useEffectEvent } from 'react';
import type { editor } from 'monaco-editor';
import { findBuffer } from '../app/bufferList';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import type { EditorBuffer } from '../types/editor';
import { attachPeerFollow, type PeerFollowHost } from './peerFollowView';
import { fromSessionBufferPath } from './sessionBridge';

/** Takes the editor to the peer the user jumps to or follows. */
export function usePeerFollow({
    editorInstance,
    buffers,
    activeBufferId,
    openSessionPath,
    showBuffer,
    showError,
}: {
    editorInstance: editor.IStandaloneCodeEditor | null;
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    openSessionPath: (
        path: string,
        activate: boolean,
        isWanted: () => boolean,
    ) => Promise<void>;
    /** Show an open buffer without it counting as the user's own switch. */
    showBuffer: (bufferId: string) => void;
    showError: (message: string) => void;
}): void {
    const monaco = useCustomMonaco();

    const showFile = useEffectEvent<PeerFollowHost['showFile']>(
        async (path, isWanted) => {
            const bufferId = fromSessionBufferPath(path);
            if (bufferId === null) {
                return;
            }
            if (!findBuffer(buffers, bufferId)) {
                await openSessionPath(path, false, isWanted);
                if (!isWanted()) {
                    return;
                }
            }
            showBuffer(bufferId);
        },
    );
    const onJumpFailed = useEffectEvent((peerName: string, path: string) =>
        showError(`Failed to open the file ${peerName} is in: ${path}`),
    );

    // Attaches again for each buffer shown: this effect runs after the editor
    // has put back the buffer's own caret and scroll, so a reveal outlasts it.
    useEffect(
        () =>
            attachPeerFollow(editorInstance, monaco, {
                onJumpFailed: (peerName, path) => onJumpFailed(peerName, path),
                showFile: (path, isWanted) => showFile(path, isWanted),
            }),
        [editorInstance, monaco, activeBufferId],
    );
}
