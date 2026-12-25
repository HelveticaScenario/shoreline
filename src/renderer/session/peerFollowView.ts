import type { editor } from 'monaco-editor';
import type { RemoteCursorState } from '../../shared/sessionTypes';
import { getPeerTarget, releasePeer, subscribePeerTarget } from './peerFollow';
import {
    getSessionBridgeState,
    getSessionCursors,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
    subscribeSessionCursors,
} from './sessionBridge';
import { cursorPosition, subscribeSessionDocs } from './sessionEditorBinding';

export interface PeerFollowHost {
    /** Show the session file at `path`, unless `isWanted` no longer holds
     *  once it has loaded. */
    showFile: (path: string, isWanted: () => boolean) => Promise<void>;
    onJumpFailed: (path: string) => void;
}

/** Whether `path` is a tab everyone has. A cursor can outlive its file's tab
 *  for a moment, and opening that file would give this user a tab of their own. */
function isShared(path: string): boolean {
    const { openEditors } = getSessionBridgeState().snapshot;
    return openEditors?.includes(path) ?? false;
}

/** Whether the target, whoever it is by then, has their cursor in `path`. */
function isTargetIn(path: string): boolean {
    const target = getPeerTarget();
    return (
        target !== null &&
        getSessionCursors().get(target.peerId)?.filePath === path
    );
}

/**
 * Take the editor to the peer of `peerFollow`'s store: at once, and as their
 * cursor, the shared text or the target changes. The user takes it back by
 * giving it the focus, which a follow's own scrolling and file switches never
 * do. Returns the detach.
 */
export function attachPeerFollow(
    editor: editor.IStandaloneCodeEditor | null,
    host: PeerFollowHost,
): () => void {
    /** The file being opened, for whoever is the target once it has loaded. */
    let opening: string | null = null;
    /** The cursor last brought into view, so a user who scrolls away stays
     *  there until the next one arrives. */
    let revealed: RemoteCursorState | null = null;

    const open = (path: string): void => {
        const fail = () => {
            if (getPeerTarget()?.mode === 'jump' && isTargetIn(path)) {
                releasePeer();
                host.onJumpFailed(path);
            }
        };
        if (!isShared(path)) {
            fail();
            return;
        }
        if (opening === path) {
            return;
        }
        opening = path;
        void host
            .showFile(path, () => isTargetIn(path) && isShared(path))
            .catch(fail)
            .finally(() => {
                if (opening === path) {
                    opening = null;
                }
            });
    };

    const update = (): void => {
        const target = getPeerTarget();
        if (!target) {
            return;
        }
        const { peers, status } = getSessionBridgeState().snapshot;
        if (
            status !== 'connected' ||
            !peers.some((p) => p.id === target.peerId)
        ) {
            releasePeer();
            return;
        }
        const cursor = getSessionCursors().get(target.peerId);
        if (!cursor) {
            if (target.mode === 'jump') {
                releasePeer();
            }
            return;
        }
        const model = editor?.getModel();
        if (
            !editor ||
            !model ||
            modelUriToSessionBufferPath(model.uri) !== cursor.filePath
        ) {
            open(cursor.filePath);
            return;
        }
        const position = cursorPosition(model, cursor);
        if (!position) {
            return;
        }
        if (target.mode === 'jump') {
            releasePeer();
            editor.setPosition(position);
            editor.revealPositionInCenterIfOutsideViewport(position);
            editor.focus();
        } else if (revealed !== cursor) {
            revealed = cursor;
            editor.revealPositionInCenterIfOutsideViewport(position);
        }
    };

    // Monaco's own focus event comes only once it has noticed an earlier blur,
    // which it does on a timer.
    const container = editor?.getContainerDomNode();
    container?.addEventListener('focusin', releasePeer);
    const disposables = [
        () => container?.removeEventListener('focusin', releasePeer),
        subscribePeerTarget(() => {
            revealed = null;
            update();
        }),
        subscribeSessionBridge(update),
        subscribeSessionCursors(update),
        subscribeSessionDocs(update),
    ];
    update();
    return () => {
        for (const dispose of disposables) {
            dispose();
        }
    };
}
