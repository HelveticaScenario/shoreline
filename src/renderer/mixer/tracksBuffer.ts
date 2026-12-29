import type { editor } from 'monaco-editor';
import { findBuffer } from '../app/bufferList';
import { getBufferId, isUntitledId } from '../app/buffers';
import type { ModelAnchors } from '../app/modelAnchors';
import { remapPath } from '../app/remapPath';
import {
    activeSessionBufferPath,
    isInMultiplayerSession,
} from '../session/sessionBridge';
import type { EditorBuffer } from '../types/editor';

/**
 * The buffer the mixers' tracks were built from, which their moves are
 * written to. It stays through a stop, while the mixers still show those
 * tracks. Its path identity alone says which buffer it is, open or closed.
 */
export class TracksBuffer {
    editor: editor.IStandaloneCodeEditor | null = null;
    /** The path identity of the buffer the editor shows. */
    visiblePath: string | undefined = undefined;
    /** Anchors on each track's label, index-aligned with the store's
     *  strips; they follow the label as the user edits around it. */
    private anchors: ModelAnchors | null = null;
    private currentPath: string | null = null;
    /** The buffers open at the last `follow`. */
    private open: EditorBuffer[] = [];

    /** Take over an applied patch's label anchors and its buffer's path. */
    set(anchors: ModelAnchors | null, path: string | null): void {
        this.anchors?.clear();
        this.anchors = anchors;
        this.currentPath = path;
    }

    /** The buffer's path identity, or null once an untitled one is closed. */
    get path(): string | null {
        return this.currentPath;
    }

    /**
     * Take the path an untitled buffer is saved to, given `buffers`, the open
     * ones, and let go of one that closed, since the next untitled buffer
     * takes its id. A session can play an untitled buffer before this window
     * opens it, so there only one that was open counts as closed.
     */
    follow(buffers: EditorBuffer[]): void {
        const { currentPath: path, open } = this;
        this.open = buffers;
        if (path === null || !isUntitledId(path) || findBuffer(buffers, path)) {
            return;
        }
        // A saved buffer keeps its id. In a session a file saved from an
        // earlier untitled buffer can have the same one.
        const saved = buffers.find(
            (b) => b.id === path && !findBuffer(open, getBufferId(b)),
        );
        if (saved) {
            this.currentPath = getBufferId(saved);
        } else if (findBuffer(open, path) || !isInMultiplayerSession()) {
            this.currentPath = null;
        }
    }

    /** Follow the buffer's file, open or closed, when it or a folder holding
     *  it moves from `oldPath` to `newPath`. */
    move(oldPath: string, newPath: string): void {
        if (this.currentPath !== null) {
            this.currentPath = remapPath(this.currentPath, oldPath, newPath);
        }
    }

    /** Whether the editor shows the buffer. */
    isShown(): boolean {
        return (
            this.currentPath !== null && this.visiblePath === this.currentPath
        );
    }

    /** The current offset of the label of strip `index`, or null when it has
     *  none. */
    labelOffset(index: number): number | null {
        return this.anchors?.offsetOf(index) ?? null;
    }

    /** The buffer's model, or null when it is closed. */
    model(): editor.ITextModel | null {
        const model = this.isShown()
            ? this.editor?.getModel()
            : this.anchors?.model;
        return model && !model.isDisposed() ? model : null;
    }

    /** The buffer's path in the active session, or null when solo. */
    sessionPath(): string | null {
        return activeSessionBufferPath(this.currentPath);
    }
}
