import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';

const CONTENT_KEY = 'content';
const LOCAL_ORIGIN = 'monaco-local';
const REMOTE_ORIGIN = 'session-remote';
const HYDRATE_ORIGIN = 'session-hydrate';

/** Minimal subset of Monaco `ITextModel` needed by `YjsModelBinding` (easy to mock in unit tests). */
export interface BindableTextModel {
    isDisposed(): boolean;
    getEOL(): string;
    setEOL(eol: number): void;
    getValue(): string;
    getFullModelRange(): {
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
    };
    getPositionAt(offset: number): { lineNumber: number; column: number };
    applyEdits(
        operations: Array<{
            range: {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            };
            text: string | null;
            forceMoveMarkers?: boolean;
        }>,
    ): unknown;
}

export interface LocalContentChange {
    rangeOffset: number;
    rangeLength: number;
    text: string;
}

export interface YjsModelBindingHost {
    /** Monaco `EndOfLineSequence.LF` numeric value (always `0`). */
    readonly eolLf: number;
    isConnected: () => boolean;
    getModel: (relPath: string) => BindableTextModel | null;
    isActiveModel: (model: BindableTextModel) => boolean;
    getDocState: (relPath: string) => Promise<Uint8Array | null>;
    openFile: (
        relPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    closeFile: (relPath: string) => void;
    sendUpdate: (relPath: string, update: Uint8Array) => void;
    onRemoteContent: (relPath: string, content: string) => void;
    onModelSynced: (content: string) => void;
    /** Called after `entry.doc` mutates (local edit, remote delta, or initial hydration). */
    onDocChanged?: (relPath: string, hydratedNow?: boolean) => void;
    /** Called whenever `applyingRemote` transitions so model listeners can ignore remote edits. */
    onApplyingRemoteChange?: (applying: boolean) => void;
}

interface RendererDocEntry {
    path: string;
    doc: Y.Doc;
    text: Y.Text;
    undoManager: Y.UndoManager;
    hydrated: boolean;
    failed: boolean;
    preHydrateText: string | null;
    pendingLocal: Array<readonly LocalContentChange[]>;
    pendingRemote: Uint8Array[];
    disposed: boolean;
}

interface RawEditOp {
    startOffset: number;
    endOffset: number;
    text: string;
}

function yDeltaToEditOps(delta: Y.YTextEvent['delta']): RawEditOp[] {
    const ops: RawEditOp[] = [];
    let preOffset = 0;
    for (const item of delta) {
        if (typeof item.retain === 'number') {
            preOffset += item.retain;
        } else if (typeof item.delete === 'number') {
            const startOffset = preOffset;
            preOffset += item.delete;
            ops.push({ endOffset: preOffset, startOffset, text: '' });
        } else if (typeof item.insert === 'string') {
            const prev = ops.at(-1);
            if (prev && prev.endOffset === preOffset) {
                prev.text += item.insert;
            } else {
                ops.push({
                    endOffset: preOffset,
                    startOffset: preOffset,
                    text: item.insert,
                });
            }
        }
    }
    return ops;
}

/**
 * Pure-TypeScript binding between per-file Yjs documents and Monaco models.
 *
 * - Owns a per-file `Y.UndoManager` scoped to `LOCAL_ORIGIN` so Cmd+Z / Cmd+Shift+Z
 *   reverts only the local user's edits and never deletes a remote peer's text.
 * - Normalizes every bound model to LF before applying deltas so UTF-16 offsets
 *   match across macOS, Linux, and Windows peers.
 * - Provides `Y.RelativePosition` encode/resolve helpers for remote cursors and
 *   semantic control anchors.
 */
export class YjsModelBinding {
    private readonly docs = new Map<string, RendererDocEntry>();
    private applyingRemote = false;

    constructor(private readonly host: YjsModelBindingHost) {}

    get isApplyingRemote(): boolean {
        return this.applyingRemote;
    }

    hasDoc(relPath: string): boolean {
        return this.docs.has(relPath);
    }

    getText(relPath: string): string | null {
        const entry = this.docs.get(relPath);
        return entry && !entry.disposed && entry.hydrated
            ? entry.text.toJSON()
            : null;
    }

    /** Ensure a renderer Y.Doc exists for `relPath` and hydrate it from Main. */
    ensureDoc(relPath: string): void {
        const existing = this.docs.get(relPath);
        if (existing && !existing.disposed) {
            if (existing.failed) {
                existing.failed = false;
                void this.hydrateDoc(existing);
            }
            return;
        }
        const doc = new Y.Doc();
        const text = doc.getText(CONTENT_KEY);
        const undoManager = new Y.UndoManager(text, {
            trackedOrigins: new Set([LOCAL_ORIGIN]),
        });
        const initialModel = this.host.getModel(relPath);
        const preHydrateText =
            initialModel && !initialModel.isDisposed()
                ? normalizeLf(initialModel.getValue())
                : null;
        const entry: RendererDocEntry = {
            disposed: false,
            doc,
            failed: false,
            hydrated: false,
            path: relPath,
            pendingLocal: [],
            pendingRemote: [],
            preHydrateText,
            text,
            undoManager,
        };

        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (
                (origin === LOCAL_ORIGIN || origin === undoManager) &&
                this.host.isConnected()
            ) {
                this.host.sendUpdate(entry.path, update);
            }
        });

        text.observe((yEvent, tx) => {
            if (tx.origin === LOCAL_ORIGIN || tx.origin === HYDRATE_ORIGIN) {
                return;
            }
            this.handleObservedDelta(entry.path, yEvent.delta, text.toJSON());
        });

        this.docs.set(relPath, entry);
        void this.hydrateDoc(entry);
    }

    /** Re-key a tracked doc in place on file/folder rename without destroying its Y.Doc or UndoManager. */
    rename(oldRel: string, newRel: string): void {
        if (oldRel === newRel) {
            return;
        }
        const direct = this.docs.get(oldRel);
        if (direct && !direct.disposed) {
            const existingDest = this.docs.get(newRel);
            if (existingDest && existingDest !== direct) {
                this.disposeEntry(existingDest);
            }
            this.docs.delete(oldRel);
            direct.path = newRel;
            this.docs.set(newRel, direct);
        }
        const prefix = `${oldRel}/`;
        for (const [key, entry] of [...this.docs]) {
            if (!key.startsWith(prefix)) {
                continue;
            }
            const nextKey = `${newRel}${key.slice(oldRel.length)}`;
            const existingDest = this.docs.get(nextKey);
            if (existingDest && existingDest !== entry) {
                this.disposeEntry(existingDest);
            }
            this.docs.delete(key);
            entry.path = nextKey;
            this.docs.set(nextKey, entry);
        }
    }

    /** Synchronize tracked docs against the currently open session files, closing dropped tabs. */
    syncOpenFiles(openRelPaths: ReadonlySet<string>): void {
        for (const rel of openRelPaths) {
            this.ensureDoc(rel);
        }
        for (const [rel, entry] of [...this.docs]) {
            if (!openRelPaths.has(rel)) {
                this.disposeEntry(entry);
                this.docs.delete(rel);
                this.host.closeFile(rel);
            }
        }
    }

    /**
     * Prepare a Monaco model for collaborative editing: force LF EOL, ensure its
     * Yjs doc exists, and reconcile the model if the doc is already hydrated.
     */
    attachModel(relPath: string, model: BindableTextModel): void {
        this.setModelLfQuietly(model);
        this.ensureDoc(relPath);
        const entry = this.docs.get(relPath);
        if (entry && !entry.disposed) {
            if (entry.hydrated) {
                const text = entry.text.toJSON();
                if (normalizeLf(model.getValue()) !== text) {
                    this.replaceModelText(model, text);
                    if (this.host.isActiveModel(model)) {
                        this.host.onModelSynced(text);
                    }
                }
            } else if (
                entry.preHydrateText === null &&
                entry.pendingLocal.length === 0
            ) {
                entry.preHydrateText = normalizeLf(model.getValue());
            }
        }
    }

    /** Apply local Monaco content changes to `relPath`'s Yjs doc. */
    applyLocalChanges(
        relPath: string,
        changes: readonly LocalContentChange[],
    ): void {
        if (
            this.applyingRemote ||
            !this.host.isConnected() ||
            changes.length === 0
        ) {
            return;
        }
        this.ensureDoc(relPath);
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed) {
            return;
        }
        if (!entry.hydrated) {
            if (!entry.failed) {
                entry.pendingLocal.push(changes);
            }
            return;
        }
        this.applyChangeBatch(entry, changes);
        this.host.onDocChanged?.(entry.path);
    }

    private applyChangeBatch(
        entry: RendererDocEntry,
        changes: readonly LocalContentChange[],
    ): void {
        entry.doc.transact(() => {
            const sorted = [...changes].sort(
                (a, b) => b.rangeOffset - a.rangeOffset,
            );
            for (const change of sorted) {
                if (
                    change.rangeOffset >= 0 &&
                    change.rangeOffset <= entry.text.length
                ) {
                    const maxDel = Math.min(
                        change.rangeLength,
                        entry.text.length - change.rangeOffset,
                    );
                    if (maxDel > 0) {
                        entry.text.delete(change.rangeOffset, maxDel);
                    }
                    const text = normalizeLf(change.text);
                    if (text.length > 0) {
                        entry.text.insert(change.rangeOffset, text);
                    }
                }
            }
        }, LOCAL_ORIGIN);
    }

    /** Apply an incoming remote Yjs update only if `relPath` is currently tracked. */
    applyRemoteUpdate(relPath: string, update: Uint8Array): void {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed) {
            return;
        }
        const bytes =
            update instanceof Uint8Array ? update : new Uint8Array(update);
        if (!entry.hydrated) {
            entry.pendingRemote.push(bytes);
            return;
        }
        Y.applyUpdate(entry.doc, bytes, REMOTE_ORIGIN);
    }

    /** Undo only the local user's last edit batch on `relPath`. */
    undo(relPath: string): boolean {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return false;
        }
        if (entry.undoManager.undoStack.length === 0) {
            return false;
        }
        entry.undoManager.undo();
        return true;
    }

    /** Redo the local user's last undone edit batch on `relPath`. */
    redo(relPath: string): boolean {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return false;
        }
        if (entry.undoManager.redoStack.length === 0) {
            return false;
        }
        entry.undoManager.redo();
        return true;
    }

    /** Encode a character offset in `relPath` as a Yjs `RelativePosition` byte array. */
    encodeRelPos(relPath: string, offset: number): number[] | undefined {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return undefined;
        }
        const clamped = Math.max(0, Math.min(offset, entry.text.length));
        const rel = Y.createRelativePositionFromTypeIndex(entry.text, clamped);
        return Array.from(Y.encodeRelativePosition(rel));
    }

    /** Resolve an encoded Yjs `RelativePosition` byte array back to a character offset. */
    resolveRelPos(
        relPath: string,
        bytes: readonly number[] | undefined,
    ): number | null {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated || !bytes?.length) {
            return null;
        }
        try {
            const rel = Y.decodeRelativePosition(new Uint8Array(bytes));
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

    disposeAll(): void {
        for (const entry of this.docs.values()) {
            this.disposeEntry(entry);
        }
        this.docs.clear();
    }

    // -------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------

    private disposeEntry(entry: RendererDocEntry): void {
        entry.disposed = true;
        entry.undoManager.destroy();
        entry.doc.destroy();
    }

    private async hydrateDoc(entry: RendererDocEntry): Promise<void> {
        try {
            let state = await this.host.getDocState(entry.path);
            if (
                (!state || state.byteLength === 0) &&
                !entry.disposed &&
                this.host.isConnected()
            ) {
                const opened = await this.host.openFile(entry.path);
                state = opened.state;
            }
            if (
                entry.disposed ||
                !this.host.isConnected() ||
                this.docs.get(entry.path) !== entry
            ) {
                return;
            }
            if (state && state.byteLength > 0) {
                Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
            }
            entry.hydrated = true;

            const hydratedText = entry.text.toJSON();
            const queuedLocal = entry.pendingLocal.splice(0);
            const canReplayLocal =
                queuedLocal.length > 0 &&
                entry.preHydrateText !== null &&
                entry.preHydrateText === hydratedText;

            if (canReplayLocal) {
                for (const batch of queuedLocal) {
                    this.applyChangeBatch(entry, batch);
                }
            }

            if (state && state.byteLength > 0) {
                const currentDocText = entry.text.toJSON();
                const model = this.host.getModel(entry.path);
                if (model && !model.isDisposed()) {
                    this.setModelLfQuietly(model);
                    if (normalizeLf(model.getValue()) !== currentDocText) {
                        this.replaceModelText(model, currentDocText);
                        if (this.host.isActiveModel(model)) {
                            this.host.onModelSynced(currentDocText);
                        }
                    }
                }
                // Always notify buffer state even when `model === null` (background tab).
                this.host.onRemoteContent(entry.path, currentDocText);
            }

            if (entry.pendingRemote.length > 0) {
                const queued = entry.pendingRemote.splice(0);
                for (const update of queued) {
                    Y.applyUpdate(entry.doc, update, REMOTE_ORIGIN);
                }
            }
            this.host.onDocChanged?.(entry.path, true);
        } catch {
            if (!entry.disposed) {
                entry.failed = true;
                entry.preHydrateText = null;
                entry.pendingLocal.length = 0;
            }
        }
    }

    private handleObservedDelta(
        relPath: string,
        delta: Y.YTextEvent['delta'],
        fullText: string,
    ): void {
        const model = this.host.getModel(relPath);
        if (model && !model.isDisposed()) {
            this.applyYDeltaToModel(model, delta, fullText);
            if (this.host.isActiveModel(model)) {
                this.host.onModelSynced(fullText);
            }
        }
        this.host.onRemoteContent(relPath, fullText);
        this.host.onDocChanged?.(relPath);
    }

    private withApplyingRemote(fn: () => void): void {
        this.applyingRemote = true;
        this.host.onApplyingRemoteChange?.(true);
        try {
            fn();
        } finally {
            this.applyingRemote = false;
            this.host.onApplyingRemoteChange?.(false);
        }
    }

    private setModelLfQuietly(model: BindableTextModel): void {
        if (model.getEOL() === '\n') {
            return;
        }
        this.withApplyingRemote(() => {
            model.setEOL(this.host.eolLf);
        });
    }

    private replaceModelText(model: BindableTextModel, nextText: string): void {
        if (normalizeLf(model.getValue()) === nextText) {
            return;
        }
        this.withApplyingRemote(() => {
            model.applyEdits([
                {
                    forceMoveMarkers: false,
                    range: model.getFullModelRange(),
                    text: nextText,
                },
            ]);
        });
    }

    private applyYDeltaToModel(
        model: BindableTextModel,
        delta: Y.YTextEvent['delta'],
        expectedText: string,
    ): void {
        this.setModelLfQuietly(model);
        const ops = yDeltaToEditOps(delta);
        this.withApplyingRemote(() => {
            if (ops.length > 0) {
                const edits = ops.map((op) => {
                    const start = model.getPositionAt(op.startOffset);
                    const end = model.getPositionAt(op.endOffset);
                    return {
                        forceMoveMarkers: false,
                        range: {
                            endColumn: end.column,
                            endLineNumber: end.lineNumber,
                            startColumn: start.column,
                            startLineNumber: start.lineNumber,
                        },
                        text: op.text,
                    };
                });
                model.applyEdits(edits);
            }
            if (normalizeLf(model.getValue()) !== expectedText) {
                model.applyEdits([
                    {
                        forceMoveMarkers: false,
                        range: model.getFullModelRange(),
                        text: expectedText,
                    },
                ]);
            }
        });
    }
}
