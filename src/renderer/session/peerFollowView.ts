import type { editor, IPosition } from 'monaco-editor';
import type { RemoteCursorState } from '../../shared/sessionTypes';
import type { Monaco } from '../hooks/useCustomMonaco';
import { EDITOR_COMMAND_SOURCE } from '../keybindings/dispatch';
import { getPeerTarget, releasePeer, subscribePeerTarget } from './peerFollow';
import {
    getSessionBridgeState,
    getSessionCursors,
    isSessionApplyingRemote,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
    subscribeSessionCursors,
} from './sessionBridge';
import {
    resolveSessionRelPos,
    subscribeSessionDocs,
} from './sessionEditorBinding';

/** The sources of a selection change the user made with the mouse or keys. */
const USER_SOURCES = new Set(['mouse', 'keyboard', EDITOR_COMMAND_SOURCE]);

export interface PeerFollowHost {
    /**
     * Show the session file at `path`, opening it if needed. A file that took
     * a while to open is shown only if `isWanted` still holds.
     */
    showFile: (path: string, isWanted: () => boolean) => Promise<void>;
    onJumpFailed: () => void;
}

/** Null while the shared text has yet to load or to reach the cursor. */
function cursorPosition(
    model: editor.ITextModel,
    cursor: RemoteCursorState,
): IPosition | null {
    if (!cursor.relPos) {
        return model.validatePosition(cursor);
    }
    const offset = resolveSessionRelPos(cursor.filePath, cursor.relPos);
    return offset === null ? null : model.getPositionAt(offset);
}

/** Release the peer once the user takes the editor into their own hands. */
function releaseOnUserInput(
    editor: editor.IStandaloneCodeEditor,
    monaco: Monaco,
): Array<() => void> {
    const { CONTENT_EMPTY, CONTENT_TEXT } = monaco.editor.MouseTargetType;
    const subs = [
        editor.onMouseDown(({ target }) => {
            if (target.type === CONTENT_TEXT || target.type === CONTENT_EMPTY) {
                releasePeer();
            }
        }),
        editor.onDidChangeCursorSelection(({ source }) => {
            if (USER_SOURCES.has(source)) {
                releasePeer();
            }
        }),
        // Without the focus, a change comes from a slider or another panel.
        editor.onDidChangeModelContent(() => {
            if (!isSessionApplyingRemote() && editor.hasTextFocus()) {
                releasePeer();
            }
        }),
    ];
    return subs.map((sub) => () => sub.dispose());
}

/**
 * Take the editor to the peer of `peerFollow`'s store: at once, and as their
 * cursor, the shared text or the target changes. Returns the detach.
 */
export function attachPeerFollow(
    editor: editor.IStandaloneCodeEditor | null,
    monaco: Monaco | null,
    host: PeerFollowHost,
): () => void {
    /** The file being opened. */
    let opening: string | null = null;
    /** Where the view last went, so a user who scrolls away stays there until
     *  the followed cursor moves. */
    let revealed: { target: unknown; position: IPosition } | null = null;

    const show = (path: string): void => {
        const target = getPeerTarget();
        if (!target || opening === path) {
            return;
        }
        opening = path;
        const isWanted = () =>
            getPeerTarget() === target &&
            getSessionCursors().get(target.peerId)?.filePath === path;
        void host
            .showFile(path, isWanted)
            .catch(() => {
                if (target.mode === 'jump' && getPeerTarget() === target) {
                    releasePeer();
                    host.onJumpFailed();
                }
            })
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
        const { snapshot } = getSessionBridgeState();
        if (
            snapshot.status !== 'connected' ||
            !snapshot.peers.some((p) => p.id === target.peerId)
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
            show(cursor.filePath);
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
            return;
        }
        if (
            revealed?.target === target &&
            revealed.position.lineNumber === position.lineNumber &&
            revealed.position.column === position.column
        ) {
            return;
        }
        revealed = { position, target };
        editor.revealPositionInCenterIfOutsideViewport(position);
    };

    const disposables = [
        subscribePeerTarget(update),
        subscribeSessionBridge(update),
        subscribeSessionCursors(update),
        subscribeSessionDocs(update),
        ...(editor && monaco ? releaseOnUserInput(editor, monaco) : []),
    ];
    update();
    return () => {
        for (const dispose of disposables) {
            dispose();
        }
    };
}
