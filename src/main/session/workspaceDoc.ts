import type { SourceEdit } from '@shoreline/lang';
import * as Y from 'yjs';

const CONTENT_KEY = 'content';
const LOCAL_RENDERER_ORIGIN = 'local-renderer';
const HOST_CONTROL_ORIGIN = 'host-control';
const REMOTE_PEER_ORIGIN = 'remote-peer';
const INIT_ORIGIN = 'init-disk';

export interface WorkspaceDocCallbacks {
    /** Emitted when local renderer edits or host control/disk edits should broadcast to peers. */
    onNetworkUpdate: (filePath: string, update: Uint8Array) => void;
    /** Emitted when remote peer updates or host control/disk edits should reach the local renderer. */
    onRendererUpdate: (filePath: string, update: Uint8Array) => void;
}

interface TrackedDoc {
    doc: Y.Doc;
    text: Y.Text;
    savedContent: string | null;
}

/** Normalize line endings to LF so macOS/Linux/Windows peers share identical UTF-16 offsets. */
export function normalizeLf(text: string): string {
    return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/**
 * Manages per-file Yjs documents in the main process for a live multiplayer workspace.
 *
 * Exchanges opaque Yjs binary updates with both Hyperswarm peers and the local
 * renderer's Monaco-bound `Y.Doc`s — eliminating raw offset races across IPC.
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
            entry.savedContent = normalizeLf(content);
        }
    }

    /** Ensure a `Y.Doc` exists for `filePath`, optionally seeding initial LF-normalized text. */
    ensureDoc(filePath: string, initialContent?: string): TrackedDoc {
        const existing = this.docs.get(filePath);
        if (existing) {
            return existing;
        }
        const doc = new Y.Doc();
        const text = doc.getText(CONTENT_KEY);
        const normalizedInit =
            initialContent !== undefined
                ? normalizeLf(initialContent)
                : undefined;
        const entry: TrackedDoc = {
            doc,
            savedContent: normalizedInit ?? null,
            text,
        };
        if (normalizedInit !== undefined && normalizedInit.length > 0) {
            doc.transact(() => {
                text.insert(0, normalizedInit);
            }, INIT_ORIGIN);
        }

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === LOCAL_RENDERER_ORIGIN) {
                this.callbacks.onNetworkUpdate(filePath, update);
            } else if (origin === HOST_CONTROL_ORIGIN) {
                this.callbacks.onNetworkUpdate(filePath, update);
                this.callbacks.onRendererUpdate(filePath, update);
            } else if (origin === REMOTE_PEER_ORIGIN) {
                this.callbacks.onRendererUpdate(filePath, update);
            }
        });

        this.docs.set(filePath, entry);
        return entry;
    }

    /** Encode full Yjs state for a peer or renderer hydrating `filePath`. */
    encodeState(filePath: string): Uint8Array | null {
        const entry = this.docs.get(filePath);
        return entry ? Y.encodeStateAsUpdate(entry.doc) : null;
    }

    /** Apply a Yjs binary update originating from the local renderer's Monaco editor. */
    applyLocalRendererUpdate(filePath: string, update: Uint8Array): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        Y.applyUpdate(entry.doc, update, LOCAL_RENDERER_ORIGIN);
    }

    /**
     * Apply one or more sequential minimal edits computed by the Host's
     * semantic control commit queue inside a single atomic Yjs transaction.
     * Keeping each edit scoped to its own literal token prevents deleting and
     * re-inserting untouched code between multiple edited fields.
     */
    applyHostAtomicEdits(filePath: string, edits: readonly SourceEdit[]): void {
        const entry = this.docs.get(filePath);
        if (!entry || edits.length === 0) {
            return;
        }
        entry.doc.transact(() => {
            for (const edit of edits) {
                const deleteCount = Math.max(0, edit.end - edit.start);
                const replacement = normalizeLf(edit.text);
                if (deleteCount > 0) {
                    entry.text.delete(edit.start, deleteCount);
                }
                if (replacement.length > 0) {
                    entry.text.insert(edit.start, replacement);
                }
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
            entry.savedContent = entry.text.toJSON();
            this.callbacks.onRendererUpdate(
                filePath,
                Y.encodeStateAsUpdate(entry.doc),
            );
            return;
        }
        Y.applyUpdate(entry.doc, update, REMOTE_PEER_ORIGIN);
    }

    /** Replace a file's content from an external disk change on the Host. */
    syncFromDisk(filePath: string, diskContent: string): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        const normalized = normalizeLf(diskContent);
        const current = entry.text.toJSON();
        entry.savedContent = normalized;
        if (current === normalized) {
            return;
        }
        let prefix = 0;
        const minLen = Math.min(current.length, normalized.length);
        while (
            prefix < minLen &&
            current.charCodeAt(prefix) === normalized.charCodeAt(prefix)
        ) {
            prefix++;
        }
        let suffix = 0;
        while (
            suffix < minLen - prefix &&
            current.charCodeAt(current.length - 1 - suffix) ===
                normalized.charCodeAt(normalized.length - 1 - suffix)
        ) {
            suffix++;
        }
        this.applyHostAtomicEdits(filePath, [
            {
                end: current.length - suffix,
                start: prefix,
                text: normalized.slice(prefix, normalized.length - suffix),
            },
        ]);
    }

    /** Rename an exact file or every tracked doc beneath a renamed folder prefix. */
    rename(oldPath: string, newPath: string): void {
        if (oldPath === newPath) {
            return;
        }
        const prefix = `${oldPath}/`;
        const matches = [...this.docs.keys()].filter(
            (key) => key === oldPath || key.startsWith(prefix),
        );
        for (const key of matches) {
            const entry = this.docs.get(key);
            if (!entry) {
                continue;
            }
            const nextKey =
                key === oldPath
                    ? newPath
                    : `${newPath}/${key.slice(prefix.length)}`;
            this.docs.delete(key);
            const state = Y.encodeStateAsUpdate(entry.doc);
            const saved = entry.savedContent;
            entry.doc.destroy();
            const next = this.ensureDoc(nextKey);
            Y.applyUpdate(next.doc, state, INIT_ORIGIN);
            next.savedContent = saved;
        }
    }

    /** Delete an exact file or every tracked doc beneath a deleted folder prefix. */
    delete(targetPath: string): void {
        const prefix = `${targetPath}/`;
        for (const key of [...this.docs.keys()]) {
            if (key === targetPath || key.startsWith(prefix)) {
                const entry = this.docs.get(key);
                if (entry) {
                    entry.doc.destroy();
                    this.docs.delete(key);
                }
            }
        }
    }

    dispose(): void {
        for (const entry of this.docs.values()) {
            entry.doc.destroy();
        }
        this.docs.clear();
    }
}
