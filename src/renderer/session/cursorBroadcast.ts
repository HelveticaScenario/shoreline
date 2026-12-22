import type { editor } from 'monaco-editor';
import type {
    RemoteCursorState,
    SessionPathRenamedEvent,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import { getFollowedPeerId, subscribePeerTarget } from './peerFollow';
import {
    getSessionBridgeState,
    isInMultiplayerSession,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from './sessionBridge';

const CURSOR_THROTTLE_MS = 50;

interface CursorBroadcastHost {
    /** The buffer id of the model at `uri`, or null when it is no buffer's. */
    bufferIdOf: (uri: editor.ITextModel['uri']) => string | null;
    encodeRelPos: (bufferId: string, offset: number) => number[] | undefined;
}

/**
 * Tells the session where this user's caret and selection are, at most every
 * `CURSOR_THROTTLE_MS`.
 *
 * While the user follows a peer, the buffers their editor moves through are the
 * peer's choice, so the others keep the caret where the user left it. That also
 * keeps two people who follow each other from dragging each other along.
 */
export class CursorBroadcast {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private lastSentAt = 0;
    /** What the others were last told; undefined before the first time. */
    private sent: RemoteCursorState | null | undefined;
    private pending: RemoteCursorState | undefined;
    /** The held caret whose file left the shared tabs, which a rename also
     *  does: a guest hears of the new tabs before the rename. */
    private closed: RemoteCursorState | null = null;
    private peerIds = new Set<string>();
    private sharedPaths: readonly string[] = [];
    private readonly disposables: Array<() => void>;

    constructor(
        private readonly editorInstance: editor.IStandaloneCodeEditor,
        private readonly host: CursorBroadcastHost,
    ) {
        const selection = editorInstance.onDidChangeCursorSelection(this.emit);
        const model = editorInstance.onDidChangeModel(this.emit);
        this.disposables = [
            () => selection.dispose(),
            () => model.dispose(),
            subscribePeerTarget(() => {
                // A click ends a follow just before it moves the caret; the
                // throttle's wait leaves only the caret's new place to send.
                this.lastSentAt = performance.now();
                this.emit();
            }),
            subscribeSessionBridge(this.onSessionChange),
        ];
        this.onSessionChange();
        this.emit();
    }

    readonly emit = (): void => {
        if (getFollowedPeerId() !== null) {
            return;
        }
        const cursor = this.localCursor();
        if (!cursor) {
            this.cancelPending();
            if (this.sent !== null) {
                this.send(null);
            }
            return;
        }
        this.pending = cursor;
        if (this.timer) {
            return;
        }
        const elapsed = performance.now() - this.lastSentAt;
        if (elapsed >= CURSOR_THROTTLE_MS) {
            this.flush();
        } else {
            this.timer = setTimeout(
                this.flush,
                Math.max(10, CURSOR_THROTTLE_MS - elapsed),
            );
        }
    };

    /** Carry a caret the user left in a renamed file or folder to its new path. */
    renamePath({ oldPath, newPath }: SessionPathRenamedEvent): void {
        const held = this.sent ?? this.closed;
        const path = held?.filePath;
        if (!path || (path !== oldPath && !path.startsWith(`${oldPath}/`))) {
            return;
        }
        const filePath = `${newPath}${path.slice(oldPath.length)}`;
        if (this.sent || this.sharedPaths.includes(filePath)) {
            this.send({ ...held, filePath });
        }
    }

    dispose(): void {
        for (const dispose of this.disposables) {
            dispose();
        }
        this.cancelPending();
        if (this.sent !== null) {
            this.send(null);
        }
    }

    private readonly onSessionChange = (): void => {
        this.dropClosedFile();
        this.greetNewPeers();
    };

    /** A follow holds the caret in a file that may close meanwhile; the others
     *  are then told of none until the follow ends. */
    private dropClosedFile(): void {
        const before = this.sharedPaths;
        this.sharedPaths = getSessionBridgeState().snapshot.openEditors ?? [];
        const path = this.sent?.filePath;
        if (
            path &&
            getFollowedPeerId() !== null &&
            before.includes(path) &&
            !this.sharedPaths.includes(path)
        ) {
            const closed = this.sent ?? null;
            this.cancelPending();
            this.send(null);
            this.closed = closed;
        }
    }

    /** The host keeps no cursors, so whoever joins hears of this one again. */
    private greetNewPeers(): void {
        const ids = new Set(
            getSessionBridgeState().snapshot.peers.map((p) => p.id),
        );
        const hasNew = [...ids].some((id) => !this.peerIds.has(id));
        this.peerIds = ids;
        if (hasNew && this.sent) {
            this.send(this.sent);
        }
    }

    private readonly flush = (): void => {
        this.timer = null;
        const cursor = this.pending;
        this.pending = undefined;
        if (cursor) {
            this.lastSentAt = performance.now();
            this.send(cursor);
        }
    };

    private cancelPending(): void {
        this.pending = undefined;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private send(cursor: RemoteCursorState | null): void {
        if (isInMultiplayerSession()) {
            this.sent = cursor;
            this.closed = null;
            void electronAPI.session.updateCursor(cursor);
        }
    }

    /** Null while the editor shows nothing the session shares. */
    private localCursor(): RemoteCursorState | null {
        const model = this.editorInstance.getModel();
        const sel = this.editorInstance.getSelection();
        const filePath = model ? modelUriToSessionBufferPath(model.uri) : null;
        const bufferId = model ? this.host.bufferIdOf(model.uri) : null;
        if (!model || !sel || !filePath || !bufferId) {
            return null;
        }
        const relPosAt = (position: { lineNumber: number; column: number }) =>
            this.host.encodeRelPos(bufferId, model.getOffsetAt(position));
        const { column, lineNumber } =
            this.editorInstance.getPosition() ?? sel.getPosition();
        const cursor: RemoteCursorState = {
            column,
            filePath,
            lineNumber,
            relPos: relPosAt({ column, lineNumber }),
        };
        if (!sel.isEmpty()) {
            cursor.selection = {
                endColumn: sel.endColumn,
                endLineNumber: sel.endLineNumber,
                startColumn: sel.startColumn,
                startLineNumber: sel.startLineNumber,
            };
            cursor.selectionStartRelPos = relPosAt(sel.getStartPosition());
            cursor.selectionEndRelPos = relPosAt(sel.getEndPosition());
        }
        return cursor;
    }
}
