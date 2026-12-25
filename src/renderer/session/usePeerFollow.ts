import { useEffect, useEffectEvent } from 'react';
import type { editor } from 'monaco-editor';
import { attachPeerFollow, type PeerFollowHost } from './peerFollowView';

/** Takes the editor to the peer the user jumps to or follows. */
export function usePeerFollow({
    editorInstance,
    activeBufferId,
    openSessionPath,
    showError,
}: {
    editorInstance: editor.IStandaloneCodeEditor | null;
    activeBufferId: string | undefined;
    openSessionPath: (
        path: string,
        activate: boolean,
        isWanted: () => boolean,
    ) => Promise<void>;
    showError: (message: string) => void;
}): void {
    const showFile = useEffectEvent<PeerFollowHost['showFile']>(
        (path, isWanted) => openSessionPath(path, true, isWanted),
    );
    const onJumpFailed = useEffectEvent((path: string) =>
        showError(`Failed to open file: ${path}`),
    );

    // Attaches again for each buffer shown: this effect runs after the editor
    // has put back the buffer's own caret and scroll, so a reveal outlasts it.
    useEffect(
        () =>
            attachPeerFollow(editorInstance, {
                onJumpFailed: (path) => onJumpFailed(path),
                showFile: (path, isWanted) => showFile(path, isWanted),
            }),
        [editorInstance, activeBufferId],
    );
}
