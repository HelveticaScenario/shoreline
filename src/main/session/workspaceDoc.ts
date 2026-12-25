import type { SourceEdit } from '@shoreline/lang';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import { seedDocFromYjsState } from './docInitialState';
import {
    isHostControlOrigin,
    observeTextMutations,
    type DocTextMutation,
    type HostControlOrigin,
} from './docTextMutation';

const CONTENT_KEY = 'content';
const LOCAL_RENDERER_ORIGIN = 'local-renderer';
const LOCAL_CONTROL_ORIGIN = 'local-control';
const INIT_ORIGIN = 'init-disk';

interface RemotePeerOrigin {
    kind: 'remote-peer';
    peerId?: string;
    isControl: boolean;
}

function isRemotePeerOrigin(origin: unknown): origin is RemotePeerOrigin {
    return (
        typeof origin === 'object' &&
        origin !== null &&
        (origin as RemotePeerOrigin).kind === 'remote-peer'
    );
}

const isLocalOrigin = (origin: unknown) =>
    origin === LOCAL_RENDERER_ORIGIN || origin === LOCAL_CONTROL_ORIGIN;

export interface WorkspaceDocCallbacks {
    /**
     * Emitted when an update should broadcast over `shoreline/yjs`.
     * `excludePeerId` is set when forwarding a remote Guest's update on the Host,
     * and `isControl` when a control moved here wrote it.
     */
    onNetworkUpdate: (
        filePath: string,
        update: Uint8Array,
        about: { excludePeerId?: string; isControl: boolean },
    ) => void;
    /** Emitted when remote peer updates or Host control/disk edits should reach the local renderer. */
    onRendererUpdate: (filePath: string, update: Uint8Array) => void;
    /** Emitted synchronously after any non-initial text mutation on a tracked doc. */
    onTextMutated?: (mutation: DocTextMutation) => void;
    /** The peer id of this process's own performer, the author of local renderer edits. */
    localPeerId?: () => string;
}

interface TrackedDoc {
    /** Mutable current workspace-relative path so `rename` works in place without destroying the doc. */
    path: string;
    doc: Y.Doc;
    text: Y.Text;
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
            path: filePath,
            savedContent: normalizedInit ?? null,
            text,
        };
        const seededFromYjs = seedDocFromYjsState(
            doc,
            initialYjsState,
            INIT_ORIGIN,
        );
        if (seededFromYjs && entry.savedContent === null) {
            entry.savedContent = text.toJSON();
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
        const { onTextMutated } = this.callbacks;
        if (onTextMutated) {
            observeTextMutations(text, entry, {
                authorOf: (origin) =>
                    this.typedBy(origin) ??
                    (isHostControlOrigin(origin)
                        ? (origin.peerId ?? null)
                        : null),
                initOrigin: INIT_ORIGIN,
                isControl: (origin) =>
                    origin === LOCAL_CONTROL_ORIGIN ||
                    ((isHostControlOrigin(origin) ||
                        isRemotePeerOrigin(origin)) &&
                        origin.isControl),
                onMutation: onTextMutated,
            });
        }

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (isLocalOrigin(origin)) {
                this.callbacks.onNetworkUpdate(entry.path, update, {
                    isControl: origin === LOCAL_CONTROL_ORIGIN,
                });
            } else if (isHostControlOrigin(origin)) {
                this.callbacks.onNetworkUpdate(entry.path, update, {
                    isControl: origin.isControl,
                });
                this.callbacks.onRendererUpdate(entry.path, update);
            } else if (isRemotePeerOrigin(origin)) {
                this.callbacks.onRendererUpdate(entry.path, update);
                if (origin.peerId) {
                    this.callbacks.onNetworkUpdate(entry.path, update, {
                        excludePeerId: origin.peerId,
                        isControl: origin.isControl,
                    });
                }
            }
        });

        this.docs.set(filePath, entry);
        return entry;
    }

    /** The performer who typed a transaction with `origin`, or null for any other change. */
    private typedBy(origin: unknown): string | null {
        if (isLocalOrigin(origin)) {
            return this.callbacks.localPeerId?.() ?? LOCAL_RENDERER_ORIGIN;
        }
        return isRemotePeerOrigin(origin) ? (origin.peerId ?? null) : null;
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
     * Only a single update can be one that a control wrote: a sync holds
     * everything a peer did while away, typing included.
     */
    handleSyncMessage(
        filePath: string,
        payload: Uint8Array,
        senderPeerId?: string,
        isControl = false,
    ): { reply: Uint8Array | null; messageType: number } | null {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return null;
        }
        const decoder = decoding.createDecoder(payload);
        const replyEncoder = encoding.createEncoder();
        const origin: RemotePeerOrigin = {
            isControl:
                isControl &&
                decoding.peekVarUint(decoder) === syncProtocol.messageYjsUpdate,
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

    /**
     * Apply a Yjs binary update originating from the local renderer's Monaco
     * editor, `isControl` if a control moved there wrote it.
     */
    applyLocalRendererUpdate(
        filePath: string,
        update: Uint8Array,
        isControl = false,
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        Y.applyUpdate(
            entry.doc,
            update,
            isControl ? LOCAL_CONTROL_ORIGIN : LOCAL_RENDERER_ORIGIN,
        );
    }

    /**
     * Apply one or more sequential minimal edits computed by the Host's
     * semantic control commit queue inside a single atomic Yjs transaction, or
     * read from disk, which `isControl` is false for.
     */
    applyHostAtomicEdits(
        filePath: string,
        edits: readonly SourceEdit[],
        authorPeerId?: string,
        isControl = true,
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry || edits.length === 0) {
            return;
        }
        const origin: HostControlOrigin = {
            isControl,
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
        isControl = false,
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
            isControl,
            kind: 'remote-peer',
            peerId: senderPeerId,
        };
        Y.applyUpdate(entry.doc, update, origin);
    }

    /**
     * Replace a file's content with what was written to disk on the Host, as
     * an edit by `authorPeerId`.
     */
    syncFromDisk(
        filePath: string,
        diskContent: string,
        authorPeerId: string,
    ): void {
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
        this.applyHostAtomicEdits(
            filePath,
            [
                {
                    end: current.length - suffix,
                    start: prefix,
                    text: normalized.slice(prefix, normalized.length - suffix),
                },
            ],
            authorPeerId,
            false,
        );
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
     * Returns the new path of each moved doc.
     */
    rename(oldPath: string, newPath: string): string[] {
        if (oldPath === newPath) {
            return [];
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
        return moved.map(([nextKey]) => nextKey);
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
