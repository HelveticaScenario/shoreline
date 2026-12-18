import type { SourceEdit } from '@shoreline/lang';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';

const CONTENT_KEY = 'content';
const LOCAL_RENDERER_ORIGIN = 'local-renderer';
const INIT_ORIGIN = 'init-disk';

interface HostControlOrigin {
    kind: 'host-control';
    peerId?: string;
}

function isHostControlOrigin(origin: unknown): origin is HostControlOrigin {
    return (
        typeof origin === 'object' &&
        origin !== null &&
        (origin as HostControlOrigin).kind === 'host-control'
    );
}

interface RemotePeerOrigin {
    kind: 'remote-peer';
    peerId?: string;
}

function isRemotePeerOrigin(origin: unknown): origin is RemotePeerOrigin {
    return (
        typeof origin === 'object' &&
        origin !== null &&
        (origin as RemotePeerOrigin).kind === 'remote-peer'
    );
}

export interface DocEditedRange {
    startOffset: number;
    endOffset: number;
    startRel: Uint8Array;
    endRel: Uint8Array;
    isDelete: boolean;
}

export interface DocTextMutation {
    filePath: string;
    beforeText: string;
    afterText: string;
    /** Origin class of the transaction that mutated the document. */
    authorKind: 'local-renderer' | 'remote-peer' | 'host-control';
    /** Authoring peer ID when known (`undefined` for local renderer -> Host selfId, or disk sync). */
    authorPeerId?: string;
    /** Contiguous non-formatting ranges touched in `afterText`, anchored via Yjs RelativePosition. */
    editedRanges: readonly DocEditedRange[];
    /** Resolves an earlier encoded `Y.RelativePosition` against this doc's current text. */
    resolveRelPos: (relPos: Uint8Array) => number | null;
}

export interface WorkspaceDocCallbacks {
    /**
     * Emitted when an update should broadcast over `shoreline/yjs`.
     * `excludePeerId` is set when forwarding a remote Guest's update on the Host.
     */
    onNetworkUpdate: (
        filePath: string,
        update: Uint8Array,
        excludePeerId?: string,
    ) => void;
    /** Emitted when remote peer updates or Host control/disk edits should reach the local renderer. */
    onRendererUpdate: (filePath: string, update: Uint8Array) => void;
    /** Emitted synchronously after any non-initial text mutation on a tracked doc. */
    onTextMutated?: (mutation: DocTextMutation) => void;
}

interface TrackedDoc {
    /** Mutable current workspace-relative path so `rename` works in place without destroying the doc. */
    path: string;
    doc: Y.Doc;
    text: Y.Text;
    lastText: string;
    savedContent: string | null;
}

/**
 * Manages per-file Yjs documents in the main process for a live multiplayer workspace.
 *
 * Uses `y-protocols/sync` (`SyncStep1` / `SyncStep2` / `Update`) on the network
 * channel and exchanges opaque Yjs updates with the local renderer's Monaco-bound `Y.Doc`s.
 */
export class WorkspaceDocStore {
    private readonly docs = new Map<string, TrackedDoc>();

    constructor(private readonly callbacks: WorkspaceDocCallbacks) {}

    has(filePath: string): boolean {
        return this.docs.has(filePath);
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

    /** Ensure a `Y.Doc` exists for `filePath`, optionally seeding initial LF-normalized text or an existing Yjs state update. */
    ensureDoc(
        filePath: string,
        initialContent?: string,
        initialYjsState?: Uint8Array,
    ): TrackedDoc {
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
            lastText: '',
            path: filePath,
            savedContent: normalizedInit ?? null,
            text,
        };
        let seededFromYjs = false;
        if (initialYjsState && initialYjsState.byteLength > 0) {
            try {
                const bytes =
                    initialYjsState instanceof Uint8Array
                        ? initialYjsState
                        : new Uint8Array(initialYjsState);
                Y.applyUpdate(doc, bytes, INIT_ORIGIN);
                seededFromYjs = true;
                if (entry.savedContent === null) {
                    entry.savedContent = text.toJSON();
                }
            } catch {
                // Corrupt or incompatible initial Yjs bytes: fall back to text seeding.
            }
        }
        if (
            !seededFromYjs &&
            normalizedInit !== undefined &&
            normalizedInit.length > 0
        ) {
            doc.transact(() => {
                text.insert(0, normalizedInit);
            }, INIT_ORIGIN);
        }
        entry.lastText = text.toJSON();

        text.observe((yEvent, tx) => {
            const beforeText = entry.lastText;
            const afterText = text.toJSON();
            entry.lastText = afterText;
            if (tx.origin === INIT_ORIGIN || beforeText === afterText) {
                return;
            }
            if (!this.callbacks.onTextMutated) {
                return;
            }
            let authorKind: DocTextMutation['authorKind'];
            let authorPeerId: string | undefined;
            if (tx.origin === LOCAL_RENDERER_ORIGIN) {
                authorKind = 'local-renderer';
            } else if (isRemotePeerOrigin(tx.origin)) {
                authorKind = 'remote-peer';
                authorPeerId = tx.origin.peerId;
            } else if (isHostControlOrigin(tx.origin)) {
                authorKind = 'host-control';
                authorPeerId = tx.origin.peerId;
            } else {
                return;
            }
            let afterCursor = 0;
            let beforeCursor = 0;
            const isWord = (ch: string | undefined): boolean =>
                ch !== undefined && /[\w$]/.test(ch);
            const editedRanges: DocEditedRange[] = [];
            const pushInsertRange = (
                startOffset: number,
                endOffset: number,
            ) => {
                if (endOffset <= startOffset) {
                    return;
                }
                const inserted = afterText.slice(startOffset, endOffset);
                const purelyFormatting =
                    inserted.trim().length === 0 &&
                    !(
                        isWord(afterText[startOffset - 1]) &&
                        isWord(afterText[endOffset])
                    );
                if (purelyFormatting) {
                    return;
                }
                const clampedStart = Math.max(
                    0,
                    Math.min(startOffset, text.length),
                );
                const clampedEnd = Math.max(
                    clampedStart,
                    Math.min(endOffset, text.length),
                );
                const startRel = Y.encodeRelativePosition(
                    Y.createRelativePositionFromTypeIndex(
                        text,
                        clampedStart,
                        0,
                    ),
                );
                const endRel = Y.encodeRelativePosition(
                    Y.createRelativePositionFromTypeIndex(
                        text,
                        clampedEnd,
                        clampedEnd > clampedStart ? -1 : 0,
                    ),
                );
                editedRanges.push({
                    endOffset: clampedEnd,
                    endRel,
                    isDelete: false,
                    startOffset: clampedStart,
                    startRel,
                });
            };
            const pushDeleteRange = (atAfter: number, deleted: string) => {
                if (deleted.length === 0) {
                    return;
                }
                const purelyFormatting =
                    deleted.trim().length === 0 &&
                    !(
                        isWord(afterText[atAfter - 1]) &&
                        isWord(afterText[atAfter])
                    );
                if (purelyFormatting) {
                    return;
                }
                const clamped = Math.max(0, Math.min(atAfter, text.length));
                const rel = Y.encodeRelativePosition(
                    Y.createRelativePositionFromTypeIndex(text, clamped, 0),
                );
                editedRanges.push({
                    endOffset: clamped,
                    endRel: rel,
                    isDelete: true,
                    startOffset: clamped,
                    startRel: rel,
                });
            };

            const ops = yEvent.delta;
            for (let i = 0; i < ops.length; i++) {
                const op = ops[i];
                if (typeof op.retain === 'number') {
                    afterCursor += op.retain;
                    beforeCursor += op.retain;
                    continue;
                }
                // Coalesce adjacent delete+insert (or insert+delete) replacement
                // pairs and strip their common prefix/suffix so bulk replacements
                // (e.g. Prettier / Monaco format edits) only stamp the exact diff.
                const next = ops[i + 1];
                const isDelIns =
                    typeof op.delete === 'number' &&
                    typeof next?.insert === 'string';
                const isInsDel =
                    typeof op.insert === 'string' &&
                    typeof next?.delete === 'number';
                if (isDelIns || isInsDel) {
                    const delLen = isDelIns
                        ? (op.delete as number)
                        : (next.delete as number);
                    const insStr = isInsDel
                        ? (op.insert as string)
                        : (next.insert as string);
                    const deleted = beforeText.slice(
                        beforeCursor,
                        beforeCursor + delLen,
                    );
                    let prefix = 0;
                    const minLen = Math.min(deleted.length, insStr.length);
                    while (
                        prefix < minLen &&
                        deleted.charCodeAt(prefix) === insStr.charCodeAt(prefix)
                    ) {
                        prefix += 1;
                    }
                    let suffix = 0;
                    while (
                        suffix < minLen - prefix &&
                        deleted.charCodeAt(deleted.length - 1 - suffix) ===
                            insStr.charCodeAt(insStr.length - 1 - suffix)
                    ) {
                        suffix += 1;
                    }
                    const diffStart = afterCursor + prefix;
                    const diffEnd = afterCursor + insStr.length - suffix;
                    const diffDeleted = deleted.slice(
                        prefix,
                        deleted.length - suffix,
                    );
                    if (diffEnd > diffStart) {
                        pushInsertRange(diffStart, diffEnd);
                    } else if (diffDeleted.length > 0) {
                        pushDeleteRange(diffStart, diffDeleted);
                    }
                    beforeCursor += delLen;
                    afterCursor += insStr.length;
                    i += 1;
                    continue;
                }
                if (typeof op.insert === 'string') {
                    const startOffset = afterCursor;
                    const endOffset = afterCursor + op.insert.length;
                    afterCursor = endOffset;
                    pushInsertRange(startOffset, endOffset);
                } else if (typeof op.delete === 'number') {
                    const deleted = beforeText.slice(
                        beforeCursor,
                        beforeCursor + op.delete,
                    );
                    beforeCursor += op.delete;
                    pushDeleteRange(afterCursor, deleted);
                }
            }
            this.callbacks.onTextMutated({
                afterText,
                authorKind,
                authorPeerId,
                beforeText,
                editedRanges,
                filePath: entry.path,
                resolveRelPos: (relBytes: Uint8Array) =>
                    this.resolveRelativePosition(entry.path, relBytes),
            });
        });

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === LOCAL_RENDERER_ORIGIN) {
                this.callbacks.onNetworkUpdate(entry.path, update);
            } else if (isHostControlOrigin(origin)) {
                this.callbacks.onNetworkUpdate(entry.path, update);
                this.callbacks.onRendererUpdate(entry.path, update);
            } else if (isRemotePeerOrigin(origin)) {
                this.callbacks.onRendererUpdate(entry.path, update);
                if (origin.peerId) {
                    this.callbacks.onNetworkUpdate(
                        entry.path,
                        update,
                        origin.peerId,
                    );
                }
            }
        });

        this.docs.set(filePath, entry);
        return entry;
    }

    /** Encode full Yjs state for hydrating the local renderer's `Y.Doc`. */
    encodeState(filePath: string): Uint8Array | null {
        const entry = this.docs.get(filePath);
        return entry ? Y.encodeStateAsUpdate(entry.doc) : null;
    }

    /** Encode a `y-protocols/sync` SyncStep1 message for `filePath`. */
    encodeSyncStep1(filePath: string): Uint8Array | null {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return null;
        }
        const encoder = encoding.createEncoder();
        syncProtocol.writeSyncStep1(encoder, entry.doc);
        return encoding.toUint8Array(encoder);
    }

    /** Encode a `y-protocols/sync` SyncStep2 message (full state or diff against `stateVector`). */
    encodeSyncStep2(
        filePath: string,
        stateVector?: Uint8Array,
    ): Uint8Array | null {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return null;
        }
        const encoder = encoding.createEncoder();
        syncProtocol.writeSyncStep2(encoder, entry.doc, stateVector);
        return encoding.toUint8Array(encoder);
    }

    /** Wrap a raw Yjs update into a `y-protocols/sync` Update wire payload. */
    encodeUpdateWire(update: Uint8Array): Uint8Array {
        const encoder = encoding.createEncoder();
        syncProtocol.writeUpdate(encoder, update);
        return encoding.toUint8Array(encoder);
    }

    /**
     * Handle an incoming `y-protocols/sync` wire message for an already-tracked doc.
     * Returns an optional reply payload (e.g. `SyncStep2` when receiving `SyncStep1`).
     */
    handleSyncMessage(
        filePath: string,
        payload: Uint8Array,
        senderPeerId?: string,
    ): { reply: Uint8Array | null; messageType: number } | null {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return null;
        }
        const decoder = decoding.createDecoder(payload);
        const replyEncoder = encoding.createEncoder();
        const origin: RemotePeerOrigin = {
            kind: 'remote-peer',
            peerId: senderPeerId,
        };
        const messageType = syncProtocol.readSyncMessage(
            decoder,
            replyEncoder,
            entry.doc,
            origin,
        );
        const reply =
            encoding.length(replyEncoder) > 0
                ? encoding.toUint8Array(replyEncoder)
                : null;
        return { messageType, reply };
    }

    /**
     * Resolve an encoded `Y.RelativePosition` byte array against `filePath`'s
     * current Y.Text to a character offset, or `null` if invalid/missing.
     */
    resolveRelativePosition(
        filePath: string,
        relPosBytes: Uint8Array | readonly number[],
    ): number | null {
        const entry = this.docs.get(filePath);
        if (!entry || relPosBytes.length === 0) {
            return null;
        }
        try {
            const bytes =
                relPosBytes instanceof Uint8Array
                    ? relPosBytes
                    : new Uint8Array(relPosBytes);
            const rel = Y.decodeRelativePosition(bytes);
            const abs = Y.createAbsolutePositionFromRelativePosition(
                rel,
                entry.doc,
            );
            if (!abs || abs.type !== entry.text) {
                return null;
            }
            return abs.index;
        } catch {
            return null;
        }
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
     */
    applyHostAtomicEdits(
        filePath: string,
        edits: readonly SourceEdit[],
        authorPeerId?: string,
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry || edits.length === 0) {
            return;
        }
        const origin: HostControlOrigin = {
            kind: 'host-control',
            peerId: authorPeerId,
        };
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
        }, origin);
    }

    /** Apply a raw remote Yjs update directly (used by tests and helper callers). */
    applyRemoteUpdate(
        filePath: string,
        update: Uint8Array,
        initialSync = false,
        senderPeerId?: string,
    ): void {
        const existed = this.docs.has(filePath);
        const entry = this.ensureDoc(filePath);
        if (!existed && initialSync) {
            Y.applyUpdate(entry.doc, update, INIT_ORIGIN);
            entry.savedContent = entry.text.toJSON();
            this.callbacks.onRendererUpdate(
                entry.path,
                Y.encodeStateAsUpdate(entry.doc),
            );
            return;
        }
        const origin: RemotePeerOrigin = {
            kind: 'remote-peer',
            peerId: senderPeerId,
        };
        Y.applyUpdate(entry.doc, update, origin);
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

    /** Close and destroy a single tracked doc when no peer or tab needs it anymore. */
    close(filePath: string): void {
        const entry = this.docs.get(filePath);
        if (entry) {
            entry.doc.destroy();
            this.docs.delete(filePath);
        }
    }

    /** Close a tracked doc by its `Y.Doc` identity (safe even if renamed while in flight). */
    closeIfSame(doc: Y.Doc): void {
        for (const [key, entry] of this.docs) {
            if (entry.doc === doc) {
                entry.doc.destroy();
                this.docs.delete(key);
                return;
            }
        }
    }

    /**
     * Rename an exact file or every tracked doc beneath a renamed folder prefix
     * in place — preserving `Y.Doc` identity, `clientID`, and active observers.
     */
    rename(oldPath: string, newPath: string): void {
        if (oldPath === newPath) {
            return;
        }
        const prefix = `${oldPath}/`;
        const matches = [...this.docs.keys()].filter(
            (key) => key === oldPath || key.startsWith(prefix),
        );
        const moved: Array<[string, TrackedDoc]> = [];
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
            entry.path = nextKey;
            moved.push([nextKey, entry]);
        }
        for (const [nextKey, entry] of moved) {
            const overwritten = this.docs.get(nextKey);
            if (overwritten && overwritten !== entry) {
                overwritten.doc.destroy();
            }
            this.docs.set(nextKey, entry);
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
