import { randomUUID } from 'node:crypto';
import { diffEdits, type SourceEdit } from '@shoreline/lang';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import type { EditKind } from '../../shared/sessionTypes';
import { replaceInText } from '../../shared/yText';
import { seedDocFromYjsState } from './docInitialState';
import {
    type DocTextMutation,
    EditOrigin,
    observeTextMutations,
} from './docTextMutation';
import { bringsOnlyText, CONTENT_KEY } from './textUpdate';

const INIT_ORIGIN = 'init-disk';

export interface WorkspaceDocCallbacks {
    /**
     * Emitted when an update should broadcast over `shoreline/yjs`.
     * `excludePeerId` is set when forwarding a remote Guest's update on the Host.
     */
    onNetworkUpdate: (
        filePath: string,
        update: Uint8Array,
        about: { excludePeerId?: string; kind: EditKind },
    ) => void;
    /** Emitted when remote peer updates or Host control/disk edits should reach the local renderer. */
    onRendererUpdate: (filePath: string, update: Uint8Array) => void;
    /** Emitted synchronously after any non-initial text mutation on a tracked doc. */
    onTextMutated?: (mutation: DocTextMutation) => void;
    /** The peer id of this process's own performer, the author of local renderer edits. */
    localPeerId?: () => string;
}

interface TrackedDoc {
    /**
     * Which document it is, wherever it moves: a file made anew at the same
     * path is another one. A guest's copy has the id of the host's.
     */
    id: string;
    /** Mutable current workspace-relative path so `rename` works in place without destroying the doc. */
    path: string;
    doc: Y.Doc;
    text: Y.Text;
    savedContent: string | null;
    /** Whether edits that reach it while its tab is closed are dropped. */
    discarded: boolean;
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

    getId(filePath: string): string | null {
        return this.docs.get(filePath)?.id ?? null;
    }

    /** Takes the document at `filePath` as a copy of the host's document `id`. */
    setId(filePath: string, id: string): void {
        const entry = this.docs.get(filePath);
        if (entry) {
            entry.id = id;
        }
    }

    /** Where document `id` is, or null if there is none. */
    pathOf(id: string): string | null {
        return this.all.find((each) => each.id === id)?.path ?? null;
    }

    /** Every document's id and path. */
    get all(): Pick<TrackedDoc, 'id' | 'path'>[] {
        return [...this.docs.values()].map(({ id, path }) => ({ id, path }));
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

    /**
     * Puts a closing file's text back to what was last saved. Edits still on
     * their way go too, until `keepEdits`.
     */
    discardEdits(filePath: string): void {
        const entry = this.docs.get(filePath);
        if (entry && entry.savedContent !== null) {
            this.syncFromDisk(filePath, entry.savedContent);
            entry.discarded = true;
        }
    }

    /** Whether what a closed file holds beyond its saved text is to be dropped. */
    isDiscarded(filePath: string): boolean {
        return this.docs.get(filePath)?.discarded ?? false;
    }

    /** Keeps the edits a file has and gets, such as a control's that still plays. */
    keepEdits(filePath: string): void {
        const entry = this.docs.get(filePath);
        if (entry) {
            entry.discarded = false;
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
            discarded: false,
            doc,
            id: randomUUID(),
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
            observeTextMutations(text, entry, onTextMutated);
        }

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (!(origin instanceof EditOrigin)) {
                return;
            }
            const { author, from, kind } = origin;
            if (from !== 'renderer') {
                this.callbacks.onRendererUpdate(entry.path, update);
            }
            // An edit that a Guest gets from the Host goes no further.
            if (from !== 'peer') {
                this.callbacks.onNetworkUpdate(entry.path, update, { kind });
            } else if (author) {
                this.callbacks.onNetworkUpdate(entry.path, update, {
                    excludePeerId: author,
                    kind,
                });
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
     * Only a single update can be of a `kind`: a sync holds everything a peer
     * did while away, typing included. A message that brings anything but text
     * is dropped.
     */
    handleSyncMessage(
        filePath: string,
        payload: Uint8Array,
        senderPeerId?: string,
        kind: EditKind = 'typing',
    ): { reply: Uint8Array | null; messageType: number } | null {
        const entry = this.docs.get(filePath);
        if (!entry || !bringsOnlyText(payload)) {
            return null;
        }
        const decoder = decoding.createDecoder(payload);
        const replyEncoder = encoding.createEncoder();
        const isUpdate =
            decoding.peekVarUint(decoder) === syncProtocol.messageYjsUpdate;
        const origin = new EditOrigin(
            'peer',
            isUpdate ? kind : 'typing',
            senderPeerId,
        );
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
     * editor.
     */
    applyLocalRendererUpdate(
        filePath: string,
        update: Uint8Array,
        kind: EditKind = 'typing',
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        const author = this.callbacks.localPeerId?.();
        Y.applyUpdate(
            entry.doc,
            update,
            new EditOrigin('renderer', kind, author),
        );
    }

    /**
     * Apply one or more sequential minimal edits computed by the Host's
     * semantic control commit queue, or read from disk, inside a single atomic
     * Yjs transaction.
     */
    applyHostAtomicEdits(
        filePath: string,
        edits: readonly SourceEdit[],
        authorPeerId?: string,
        kind: EditKind = 'control',
    ): void {
        const entry = this.docs.get(filePath);
        if (!entry || edits.length === 0) {
            return;
        }
        const origin = new EditOrigin('host', kind, authorPeerId);
        entry.doc.transact(() => {
            for (const edit of edits) {
                replaceInText(
                    entry.text,
                    edit.start,
                    edit.end - edit.start,
                    normalizeLf(edit.text),
                );
            }
        }, origin);
    }

    /**
     * Makes a file's content what its disk file holds, as edits by the Host to
     * only what differs.
     */
    syncFromDisk(filePath: string, diskContent: string): void {
        const entry = this.docs.get(filePath);
        if (!entry) {
            return;
        }
        const normalized = normalizeLf(diskContent);
        entry.savedContent = normalized;
        this.applyHostAtomicEdits(
            filePath,
            diffEdits(entry.text.toJSON(), normalized).toReversed(),
            this.callbacks.localPeerId?.(),
            'typing',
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
