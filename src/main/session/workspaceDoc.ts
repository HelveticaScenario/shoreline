import * as Y from 'yjs';
import type { LocalTextChange, TextDeltaOp } from '../../shared/sessionTypes';

const CONTENT_KEY = 'content';
const LOCAL_ORIGIN = 'local-editor';
const HOST_CONTROL_ORIGIN = 'host-control';
const REMOTE_ORIGIN = 'remote-peer';
const INIT_ORIGIN = 'init-disk';

export interface WorkspaceDocCallbacks {
    /** Called whenever a local or host-control change produces a Yjs update to broadcast. */
    onLocalUpdate: (filePath: string, update: Uint8Array) => void;
    /** Called whenever a remote or host-control change mutates a file's text. */
    onTextDelta: (
        filePath: string,
        ops: TextDeltaOp[],
        fullContent?: string,
    ) => void;
}

interface TrackedDoc {
    doc: Y.Doc;
    text: Y.Text;
    savedContent: string | null;
}

/** Convert a Yjs TextEvent delta into Monaco-friendly offset ops. */
function yDeltaToOps(
    delta: Array<{ retain?: number; delete?: number; insert?: unknown }>,
): TextDeltaOp[] {
    const ops: TextDeltaOp[] = [];
    let offset = 0;
    for (const part of delta) {
        if (typeof part.retain === 'number') {
            offset += part.retain;
        } else if (typeof part.delete === 'number') {
            ops.push({
                deleteCount: part.delete,
                insertText: '',
                startOffset: offset,
            });
            // Offset stays at `offset` because the deleted characters are gone
            // from the post-op document coordinate space.
        } else if (typeof part.insert === 'string') {
            ops.push({
                deleteCount: 0,
                insertText: part.insert,
                startOffset: offset,
            });
            offset += part.insert.length;
        }
    }
    return ops;
}

/**
 * Manages per-file Yjs documents for a live multiplayer workspace.
 * Each open workspace-relative file gets its own lightweight `Y.Doc` holding a
 * `Y.Text('content')` so untouched files never consume sync bandwidth or RAM.
 */
export class WorkspaceDocStore {
    private readonly docs = new Map<string, TrackedDoc>();

    constructor(private readonly callbacks: WorkspaceDocCallbacks) {}

    has(filePath: string): boolean {
        return this.docs.has(filePath);
    }

    listPaths(): string[] {
        return [...this.docs.keys()];
    }

    getContent(filePath: string): string | null {
        return this.docs.get(filePath)?.text.toJSON() ?? null;
    }

    getSavedContent(filePath: string): string | null {
        return this.docs.get(filePath)?.savedContent ?? null;
    }

    markSaved(filePath: string, content: string): void {
        const entry = this.docs.get(filePath);
        if (entry) {
            entry.savedContent = content;
        }
    }

    /** Ensure a `Y.Doc` exists for `filePath`, optionally seeding initial disk text. */
    ensureDoc(filePath: string, initialContent?: string): TrackedDoc {
        const existing = this.docs.get(filePath);
        if (existing) {
            return existing;
        }
        const doc = new Y.Doc();
        const text = doc.getText(CONTENT_KEY);
        const entry: TrackedDoc = {
            doc,
            savedContent: initialContent ?? null,
            text,
        };
        if (initialContent !== undefined && initialContent.length > 0) {
            doc.transact(() => {
                text.insert(0, initialContent);
            }, INIT_ORIGIN);
        }

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === LOCAL_ORIGIN || origin === HOST_CONTROL_ORIGIN) {
                this.callbacks.onLocalUpdate(filePath, update);
            }
        });

        text.observe((event) => {
            const origin = event.transaction.origin;
            if (origin === LOCAL_ORIGIN || origin === INIT_ORIGIN) {
                return;
            }
            const ops = yDeltaToOps(event.delta);
            if (ops.length > 0) {
                this.callbacks.onTextDelta(filePath, ops);
            }
        });

        this.docs.set(filePath, entry);
        return entry;
    }

    /** Encode full Yjs state for a peer joining or opening `filePath`. */
    encodeState(filePath: string): Uint8Array | null {
        const entry = this.docs.get(filePath);
        return entry ? Y.encodeStateAsUpdate(entry.doc) : null;
    }

    /** Apply local editor edits (from Monaco) into the file's Yjs doc. */
    applyLocalChanges(
        filePath: string,
        changes: readonly LocalTextChange[],
    ): void {
        if (changes.length === 0) {
            return;
        }
        const entry = this.ensureDoc(filePath);
        entry.doc.transact(() => {
            // Monaco delivers multi-range changes in reverse offset order, or
            // callers may pass sequential changes; apply in given order.
            for (const change of changes) {
                if (change.deleteCount > 0) {
                    entry.text.delete(change.startOffset, change.deleteCount);
                }
                if (change.insertText.length > 0) {
                    entry.text.insert(change.startOffset, change.insertText);
                }
            }
        }, LOCAL_ORIGIN);
    }

    /**
     * Apply an atomic replacement computed by the Host's semantic control
     * commit queue. Broadcasts the Yjs update to peers AND emits a text delta
     * to the local Host editor.
     */
    applyHostAtomicEdit(
        filePath: string,
        startOffset: number,
        endOffset: number,
        replacement: string,
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        const deleteCount = Math.max(0, endOffset - startOffset);
        entry.doc.transact(() => {
            if (deleteCount > 0) {
                entry.text.delete(startOffset, deleteCount);
            }
            if (replacement.length > 0) {
                entry.text.insert(startOffset, replacement);
            }
        }, HOST_CONTROL_ORIGIN);
    }

    /** Apply a remote Yjs update received over Hyperswarm. */
    applyRemoteUpdate(
        filePath: string,
        update: Uint8Array,
        initialSync = false,
    ): void {
        const existed = this.docs.has(filePath);
        const entry = this.ensureDoc(filePath);
        if (!existed && initialSync) {
            Y.applyUpdate(entry.doc, update, INIT_ORIGIN);
            const full = entry.text.toJSON();
            entry.savedContent = full;
            this.callbacks.onTextDelta(filePath, [], full);
            return;
        }
        Y.applyUpdate(entry.doc, update, REMOTE_ORIGIN);
    }

    /** Replace a file's content from an external disk change on the Host. */
    syncFromDisk(filePath: string, diskContent: string): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        const current = entry.text.toJSON();
        entry.savedContent = diskContent;
        if (current === diskContent) {
            return;
        }
        // Compute minimal prefix/suffix diff so cursors elsewhere survive.
        let prefix = 0;
        const minLen = Math.min(current.length, diskContent.length);
        while (
            prefix < minLen &&
            current.charCodeAt(prefix) === diskContent.charCodeAt(prefix)
        ) {
            prefix++;
        }
        let suffix = 0;
        while (
            suffix < minLen - prefix &&
            current.charCodeAt(current.length - 1 - suffix) ===
                diskContent.charCodeAt(diskContent.length - 1 - suffix)
        ) {
            suffix++;
        }
        this.applyHostAtomicEdit(
            filePath,
            prefix,
            current.length - suffix,
            diskContent.slice(prefix, diskContent.length - suffix),
        );
    }

    rename(oldPath: string, newPath: string): void {
        const entry = this.docs.get(oldPath);
        if (!entry || oldPath === newPath) {
            return;
        }
        this.docs.delete(oldPath);
        // Recreate under new key so listeners emit `newPath`.
        const state = Y.encodeStateAsUpdate(entry.doc);
        const saved = entry.savedContent;
        entry.doc.destroy();
        const next = this.ensureDoc(newPath);
        Y.applyUpdate(next.doc, state, INIT_ORIGIN);
        next.savedContent = saved;
    }

    delete(filePath: string): void {
        const entry = this.docs.get(filePath);
        if (entry) {
            entry.doc.destroy();
            this.docs.delete(filePath);
        }
    }

    dispose(): void {
        for (const entry of this.docs.values()) {
            entry.doc.destroy();
        }
        this.docs.clear();
    }
}
