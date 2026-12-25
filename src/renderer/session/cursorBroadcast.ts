import type { editor } from 'monaco-editor';
import type { RemoteCursorState } from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import { getFollowedPeerId, subscribePeerTarget } from './peerFollow';
import {
    isInMultiplayerSession,
    isSessionApplyingRemote,
    modelUriToSessionBufferPath,
} from './sessionBridge';
import { encodeSessionRelPos } from './sessionEditorBinding';

const CURSOR_THROTTLE_MS = 50;

/** What `cursor` is anchored to in the shared text, whichever lines and columns
 *  that has moved to. */
const anchorsOf = (cursor: RemoteCursorState | null | undefined) =>
    JSON.stringify(
        cursor && [
            cursor.filePath,
            cursor.relPos,
            cursor.selectionStartRelPos,
            cursor.selectionEndRelPos,
        ],
    );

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
    private readonly disposables: Array<() => void>;

    constructor(private readonly editorInstance: editor.IStandaloneCodeEditor) {
        const selection = editorInstance.onDidChangeCursorSelection(() => {
            // `onTextChanged` answers for a caret that a peer's edit moved.
            if (!isSessionApplyingRemote()) {
                this.emit();
            }
        });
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
        ];
        this.emit();
    }

    readonly emit = (): void => {
        if (getFollowedPeerId() !== null) {
            return;
        }
        const cursor = this.localCursor();
        if (!cursor) {
            this.takeBack();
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

    /**
     * The shared text changed, and the editor took the caret along. So did the
     * others, unless the edit replaced the text they know the caret by.
     */
    readonly onTextChanged = (): void => {
        if (anchorsOf(this.localCursor()) !== anchorsOf(this.sent)) {
            this.emit();
        }
    };

    dispose(): void {
        for (const dispose of this.disposables) {
            dispose();
        }
        this.takeBack();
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

    /** Tell the others, once, that this user has no cursor. */
    private takeBack(): void {
        this.pending = undefined;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.sent !== null) {
            this.send(null);
        }
    }

    private send(cursor: RemoteCursorState | null): void {
        if (isInMultiplayerSession()) {
            this.sent = cursor;
            void electronAPI.session.updateCursor(cursor);
        }
    }

    /** Null while the editor shows nothing the session shares. */
    private localCursor(): RemoteCursorState | null {
        const model = this.editorInstance.getModel();
        const sel = this.editorInstance.getSelection();
        const filePath = model ? modelUriToSessionBufferPath(model.uri) : null;
        if (!model || !sel || !filePath) {
            return null;
        }
        const relPosAt = (position: { lineNumber: number; column: number }) =>
            encodeSessionRelPos(filePath, model.getOffsetAt(position));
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
