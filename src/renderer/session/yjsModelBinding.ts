import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import {
    applyLocalChangesToYText,
    applyYDeltaToModel,
    encodeRelPosFromText,
    renameDocEntries,
    replaceModelText,
    resolveRelPosInDoc,
    setModelLfQuietly,
    type BindableTextModel,
    type LocalContentChange,
} from './yjsModelOps';

const CONTENT_KEY = 'content';
const LOCAL_ORIGIN = 'monaco-local';
const REMOTE_ORIGIN = 'session-remote';
const HYDRATE_ORIGIN = 'session-hydrate';
const DEFAULT_UNDO_CAPTURE_MS = 500;

export interface YjsModelBindingHost {
    /** Monaco `EndOfLineSequence.LF` numeric value (always `0`). */
    readonly eolLf: number;
    /**
     * When true, every open buffer maintains a live `Y.Doc` + `Y.UndoManager`
     * even while solo (`!isConnected()`), seamlessly attaching to the network
     * session on `attachSession()` without discarding solo undo history.
     */
    readonly alwaysOn?: boolean;
    /** In `alwaysOn` mode, returns whether `docKey` belongs to the active session workspace. */
    isSessionDoc?: (docKey: string) => boolean;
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
    /** Called when an uncommitted code preview updates the model (falls back to `onRemoteContent`). */
    onPreviewContent?: (relPath: string, content: string) => void;
    onModelSynced: (content: string) => void;
    /** Called after `entry.doc` mutates (local edit, remote delta, or initial hydration). */
    onDocChanged?: (relPath: string, hydratedNow?: boolean) => void;
    /** Called whenever `applyingRemote` transitions so model listeners can ignore remote edits. */
    onApplyingRemoteChange?: (applying: boolean) => void;
}

interface PreviewSpan {
    start: number;
    docEnd: number;
    modelEnd: number;
}

export interface CodePreviewEdit {
    start: number;
    end: number;
    text: string;
}

function computePreviewSpan(
    docText: string,
    modelText: string,
): PreviewSpan | null {
    if (docText === modelText) {
        return null;
    }
    const minLen = Math.min(docText.length, modelText.length);
    let prefix = 0;
    while (
        prefix < minLen &&
        docText.charCodeAt(prefix) === modelText.charCodeAt(prefix)
    ) {
        prefix += 1;
    }
    let suffix = 0;
    while (
        suffix < minLen - prefix &&
        docText.charCodeAt(docText.length - 1 - suffix) ===
            modelText.charCodeAt(modelText.length - 1 - suffix)
    ) {
        suffix += 1;
    }
    return {
        docEnd: docText.length - suffix,
        modelEnd: modelText.length - suffix,
        start: prefix,
    };
}

interface RendererDocEntry {
    path: string;
    doc: Y.Doc;
    text: Y.Text;
    undoManager: Y.UndoManager;
    hydrated: boolean;
    sessionBound: boolean;
    hydrateGen: number;
    lastEditKind: 'typing' | 'gesture' | null;
    failed: boolean;
    preHydrateText: string | null;
    previewSpan: PreviewSpan | null;
    pendingLocal: Array<readonly LocalContentChange[]>;
    pendingRemote: Uint8Array[];
    disposed: boolean;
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
    private inGestureDepth = 0;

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

    /** Current Monaco model text (including any uncommitted live control preview), or Yjs doc text. */
    getModelText(relPath: string): string | null {
        const model = this.host.getModel(relPath);
        if (model && !model.isDisposed()) {
            return normalizeLf(model.getValue());
        }
        return this.getText(relPath);
    }

    /** Whether `relPath`'s Monaco model currently displays an uncommitted live control preview. */
    hasPreview(relPath: string): boolean {
        const entry = this.docs.get(relPath);
        return Boolean(entry && !entry.disposed && entry.previewSpan !== null);
    }

    /**
     * Apply sequential range edits directly to `relPath`'s Monaco model as an
     * uncommitted live preview without touching `Y.Doc` or `Y.UndoManager`.
     * Returns true if applied to a hydrated bound model.
     */
    applyCodePreviewEdits(
        relPath: string,
        edits: readonly CodePreviewEdit[],
    ): boolean {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return false;
        }
        const model = this.host.getModel(relPath);
        if (!model || model.isDisposed()) {
            return false;
        }
        if (edits.length === 0) {
            return true;
        }
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        this.withApplyingRemote(() => {
            for (const edit of edits) {
                const start = model.getPositionAt(edit.start);
                const end = model.getPositionAt(edit.end);
                model.applyEdits([
                    {
                        forceMoveMarkers: false,
                        range: {
                            endColumn: end.column,
                            endLineNumber: end.lineNumber,
                            startColumn: start.column,
                            startLineNumber: start.lineNumber,
                        },
                        text: edit.text,
                    },
                ]);
            }
        });
        const modelText = normalizeLf(model.getValue());
        entry.previewSpan = computePreviewSpan(entry.text.toJSON(), modelText);
        if (this.host.isActiveModel(model)) {
            this.host.onModelSynced(modelText);
        }
        (this.host.onPreviewContent ?? this.host.onRemoteContent)(
            relPath,
            modelText,
        );
        return true;
    }

    /** Ensure a renderer Y.Doc exists for `relPath` and seed/hydrate it. */
    ensureDoc(relPath: string): void {
        const shouldUseSession = this.shouldBindToSession(relPath);
        const existing = this.docs.get(relPath);
        if (existing && !existing.disposed) {
            if (existing.failed && shouldUseSession) {
                existing.failed = false;
                void this.hydrateDoc(existing);
            } else if (shouldUseSession && !existing.sessionBound) {
                this.rehydrateExistingForSession(existing);
            }
            return;
        }
        const initialModel = this.host.getModel(relPath);
        const preHydrateText =
            initialModel && !initialModel.isDisposed()
                ? normalizeLf(initialModel.getValue())
                : null;
        // In always-on solo mode, defer creating a Y.Doc for unvisited background
        // tabs until their Monaco model exists, so we never seed an empty doc
        // that would later overwrite the tab's real content on activation.
        if (
            !shouldUseSession &&
            this.host.alwaysOn &&
            preHydrateText === null
        ) {
            return;
        }
        const doc = new Y.Doc();
        const text = doc.getText(CONTENT_KEY);
        const undoManager = new Y.UndoManager(text, {
            captureTimeout: DEFAULT_UNDO_CAPTURE_MS,
            trackedOrigins: new Set([LOCAL_ORIGIN]),
        });
        const entry: RendererDocEntry = {
            disposed: false,
            doc,
            failed: false,
            hydrated: false,
            hydrateGen: 0,
            lastEditKind: null,
            path: relPath,
            pendingLocal: [],
            pendingRemote: [],
            preHydrateText,
            previewSpan: null,
            sessionBound: false,
            text,
            undoManager,
        };

        this.wireEntryObservers(entry);

        this.docs.set(relPath, entry);
        if (shouldUseSession) {
            void this.hydrateDoc(entry);
        } else if (this.host.alwaysOn) {
            if (preHydrateText && preHydrateText.length > 0) {
                doc.transact(() => {
                    text.insert(0, preHydrateText);
                }, HYDRATE_ORIGIN);
            }
            entry.hydrated = true;
        } else {
            void this.hydrateDoc(entry);
        }
    }

    /**
     * Transition existing always-on solo docs into a live multiplayer session
     * without destroying their `Y.Doc` or `Y.UndoManager` stack.
     */
    attachSession(): void {
        if (!this.host.isConnected()) {
            return;
        }
        for (const entry of this.docs.values()) {
            if (
                !entry.disposed &&
                !entry.sessionBound &&
                this.shouldBindToSession(entry.path)
            ) {
                this.rehydrateExistingForSession(entry);
            }
        }
    }

    /**
     * Transition back to solo mode on session disconnect, keeping local `Y.Doc`
     * buffers and `Y.UndoManager` history intact.
     */
    detachSession(): void {
        for (const entry of this.docs.values()) {
            if (entry.disposed) {
                continue;
            }
            entry.hydrateGen += 1;
            entry.sessionBound = false;
            entry.failed = false;
            entry.pendingRemote.length = 0;
            if (!entry.hydrated) {
                const model = this.host.getModel(entry.path);
                const text =
                    model && !model.isDisposed()
                        ? normalizeLf(model.getValue())
                        : (entry.preHydrateText ?? '');
                if (entry.text.toJSON() !== text) {
                    entry.doc.transact(() => {
                        if (entry.text.length > 0) {
                            entry.text.delete(0, entry.text.length);
                        }
                        if (text.length > 0) {
                            entry.text.insert(0, text);
                        }
                    }, HYDRATE_ORIGIN);
                }
                entry.pendingLocal.length = 0;
                entry.hydrated = true;
            }
        }
    }

    /**
     * Encode full Yjs state of a hydrated buffer (used when seeding a new Host
     * session). When `expectedContent` is supplied, returns `null` if the local
     * doc is out of sync (e.g. a background buffer changed on disk).
     */
    encodeState(relPath: string, expectedContent?: string): Uint8Array | null {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return null;
        }
        if (
            expectedContent !== undefined &&
            entry.text.toJSON() !== normalizeLf(expectedContent)
        ) {
            return null;
        }
        return Y.encodeStateAsUpdate(entry.doc);
    }

    /** Close the current `Y.UndoManager` capture group for `relPath`. */
    stopUndoCapturing(relPath: string): void {
        const entry = this.docs.get(relPath);
        if (entry && !entry.disposed) {
            entry.undoManager.stopCapturing();
            entry.lastEditKind = null;
        }
    }

    /**
     * Execute a synchronous edit belonging to a continuous UI gesture (e.g. slider/EQ drag):
     * - First write (`!isContinuation`) closes any prior undo step.
     * - Continuation writes coalesce into the same `Y.UndoManager` stack item regardless of elapsed time.
     * - Any non-gesture typing immediately closes the gesture's undo step via `lastEditKind`.
     */
    runInGesture(
        relPath: string,
        isContinuation: boolean,
        fn: () => void,
    ): void {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            fn();
            return;
        }
        const mergeIntoGesture =
            isContinuation && entry.lastEditKind === 'gesture';
        if (!mergeIntoGesture) {
            entry.undoManager.stopCapturing();
        }
        const prevTimeout = entry.undoManager.captureTimeout;
        if (mergeIntoGesture) {
            entry.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
        }
        this.inGestureDepth += 1;
        try {
            fn();
        } finally {
            this.inGestureDepth -= 1;
            entry.undoManager.captureTimeout = prevTimeout;
        }
    }

    /** Re-key a tracked doc in place on file/folder rename without destroying its Y.Doc or UndoManager. */
    rename(oldRel: string, newRel: string): void {
        renameDocEntries(this.docs, oldRel, newRel, (entry) =>
            this.disposeEntry(entry),
        );
    }

    /** Synchronize tracked docs against the currently open session files, closing dropped tabs. */
    syncOpenFiles(openRelPaths: ReadonlySet<string>): void {
        for (const rel of openRelPaths) {
            this.ensureDoc(rel);
        }
        for (const [rel, entry] of [...this.docs]) {
            if (!openRelPaths.has(rel)) {
                const wasSessionBound = entry.sessionBound;
                this.disposeEntry(entry);
                this.docs.delete(rel);
                if (
                    this.host.isConnected() &&
                    (!this.host.alwaysOn || wasSessionBound)
                ) {
                    this.host.closeFile(rel);
                }
            }
        }
    }

    /**
     * Synchronously commit a local Monaco preview diff (e.g. from a slider drag)
     * into `relPath`'s `Y.Doc` under `LOCAL_ORIGIN`, keeping Monaco and `Y.Doc`
     * byte-for-byte identical with zero async gap and native `Y.UndoManager`
     * support. Returns true if synced (or already identical).
     */
    syncLocalPreviewToYjs(relPath: string): boolean {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return false;
        }
        const model = this.host.getModel(relPath);
        if (!model || model.isDisposed()) {
            return false;
        }
        const modelText = normalizeLf(model.getValue());
        const docText = entry.text.toJSON();
        entry.previewSpan = null;
        if (modelText === docText) {
            return true;
        }
        let prefix = 0;
        const minLen = Math.min(docText.length, modelText.length);
        while (
            prefix < minLen &&
            docText.charCodeAt(prefix) === modelText.charCodeAt(prefix)
        ) {
            prefix += 1;
        }
        let suffix = 0;
        while (
            suffix < minLen - prefix &&
            docText.charCodeAt(docText.length - 1 - suffix) ===
                modelText.charCodeAt(modelText.length - 1 - suffix)
        ) {
            suffix += 1;
        }
        const delLen = docText.length - prefix - suffix;
        const insertText = modelText.slice(prefix, modelText.length - suffix);
        // Close any prior typing/gesture undo group before committing so the
        // continuous drag is always its own single atomic undo step (never merged
        // with preceding typing, and never recording intermediary drag values).
        entry.undoManager.stopCapturing();
        entry.doc.transact(() => {
            if (delLen > 0) {
                entry.text.delete(prefix, delLen);
            }
            if (insertText.length > 0) {
                entry.text.insert(prefix, insertText);
            }
        }, LOCAL_ORIGIN);
        entry.undoManager.stopCapturing();
        entry.lastEditKind = null;
        this.host.onDocChanged?.(entry.path);
        return true;
    }

    /** Reconcile a model back to its authoritative `Y.Doc` text (e.g. after a rejected local drag preview). */
    resyncModel(relPath: string): void {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return;
        }
        entry.previewSpan = null;
        const model = this.host.getModel(relPath);
        if (!model || model.isDisposed()) {
            return;
        }
        const text = entry.text.toJSON();
        if (normalizeLf(model.getValue()) !== text) {
            replaceModelText(model, text, this.withApplyingRemote);
            if (this.host.isActiveModel(model)) {
                this.host.onModelSynced(text);
            }
            this.host.onRemoteContent(relPath, text);
        }
    }

    /** Force a Monaco model to match its Yjs doc if already hydrated. */
    attachModel(relPath: string, model: BindableTextModel): void {
        if (model.isDisposed()) {
            return;
        }
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        this.ensureDoc(relPath);
        const entry = this.docs.get(relPath);
        if (entry && !entry.disposed) {
            if (entry.hydrated) {
                entry.previewSpan = null;
                const text = entry.text.toJSON();
                if (normalizeLf(model.getValue()) !== text) {
                    replaceModelText(model, text, this.withApplyingRemote);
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
            (!this.host.alwaysOn && !this.host.isConnected()) ||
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
        const editKind = this.inGestureDepth > 0 ? 'gesture' : 'typing';
        if (entry.lastEditKind !== null && entry.lastEditKind !== editKind) {
            entry.undoManager.stopCapturing();
        }
        entry.lastEditKind = editKind;
        const span = entry.previewSpan;
        if (span !== null) {
            const delta = span.modelEnd - span.docEnd;
            const sorted = [...changes].sort(
                (a, b) => b.rangeOffset - a.rangeOffset,
            );
            const overlaps = sorted.some(
                (c) =>
                    c.rangeOffset < span.modelEnd &&
                    c.rangeOffset + c.rangeLength > span.start,
            );
            if (!overlaps) {
                let shiftBefore = 0;
                const mapped = sorted.map((c) => {
                    if (c.rangeOffset >= span.modelEnd) {
                        return {
                            rangeLength: c.rangeLength,
                            rangeOffset: c.rangeOffset - delta,
                            text: c.text,
                        };
                    }
                    shiftBefore += normalizeLf(c.text).length - c.rangeLength;
                    return c;
                });
                applyLocalChangesToYText(
                    entry.doc,
                    entry.text,
                    mapped,
                    LOCAL_ORIGIN,
                );
                entry.previewSpan = {
                    docEnd: span.docEnd + shiftBefore,
                    modelEnd: span.modelEnd + shiftBefore,
                    start: span.start + shiftBefore,
                };
            } else {
                const mapped = sorted.map((c) => {
                    const start =
                        c.rangeOffset <= span.start
                            ? c.rangeOffset
                            : c.rangeOffset >= span.modelEnd
                              ? c.rangeOffset - delta
                              : span.start;
                    const endOffset = c.rangeOffset + c.rangeLength;
                    const end =
                        endOffset <= span.start
                            ? endOffset
                            : endOffset >= span.modelEnd
                              ? endOffset - delta
                              : span.docEnd;
                    return {
                        rangeLength: Math.max(0, end - start),
                        rangeOffset: start,
                        text: c.text,
                    };
                });
                applyLocalChangesToYText(
                    entry.doc,
                    entry.text,
                    mapped,
                    LOCAL_ORIGIN,
                );
                entry.previewSpan = null;
                this.resyncModel(relPath);
            }
        } else {
            applyLocalChangesToYText(
                entry.doc,
                entry.text,
                changes,
                LOCAL_ORIGIN,
            );
        }
        this.host.onDocChanged?.(entry.path);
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
        return encodeRelPosFromText(entry.text, offset);
    }

    /** Resolve an encoded Yjs `RelativePosition` byte array back to a character offset. */
    resolveRelPos(
        relPath: string,
        bytes: readonly number[] | undefined,
    ): number | null {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return null;
        }
        return resolveRelPosInDoc(entry.doc, entry.text, bytes);
    }

    disposeAll(): void {
        for (const entry of this.docs.values()) {
            this.disposeEntry(entry);
        }
        this.docs.clear();
    }

    private disposeEntry(entry: RendererDocEntry): void {
        entry.disposed = true;
        entry.hydrateGen += 1;
        entry.undoManager.destroy();
        entry.doc.destroy();
    }

    private async hydrateDoc(entry: RendererDocEntry): Promise<void> {
        const gen = ++entry.hydrateGen;
        try {
            let state = await this.host.getDocState(entry.path);
            if (
                (!state || state.byteLength === 0) &&
                !entry.disposed &&
                entry.hydrateGen === gen &&
                this.host.isConnected()
            ) {
                const opened = await this.host.openFile(entry.path);
                state = opened.state;
            }
            if (
                entry.disposed ||
                entry.hydrateGen !== gen ||
                !this.host.isConnected() ||
                this.docs.get(entry.path) !== entry
            ) {
                return;
            }
            let localDiffToPush: Uint8Array | null = null;
            if (state && state.byteLength > 0) {
                const localVector = Y.decodeStateVector(
                    Y.encodeStateVector(entry.doc),
                );
                if (localVector.size > 0) {
                    const probe = new Y.Doc();
                    let sharesHistory = false;
                    let remoteEmpty = false;
                    let remoteSV: Uint8Array;
                    try {
                        Y.applyUpdate(probe, state);
                        remoteSV = Y.encodeStateVector(probe);
                        const remoteVector = Y.decodeStateVector(remoteSV);
                        remoteEmpty = probe.getText(CONTENT_KEY).length === 0;
                        for (const clientId of localVector.keys()) {
                            if (remoteVector.has(clientId)) {
                                sharesHistory = true;
                                break;
                            }
                        }
                    } finally {
                        probe.destroy();
                    }
                    if (sharesHistory || remoteEmpty) {
                        Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
                        const diff = Y.encodeStateAsUpdate(entry.doc, remoteSV);
                        if (diff.byteLength > 2) {
                            localDiffToPush = diff;
                        }
                    } else {
                        // Main's doc originated from a distinct CRDT history (e.g.
                        // Guest join or reconnect to a fresh session); replace
                        // cleanly so CRDT merge never duplicates text.
                        this.replaceEntryDoc(entry);
                        Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
                    }
                } else {
                    Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
                }
            }
            entry.hydrated = true;
            entry.sessionBound = true;
            if (localDiffToPush && this.host.isConnected()) {
                this.host.sendUpdate(entry.path, localDiffToPush);
            }

            const hydratedText = entry.text.toJSON();
            const queuedLocal = entry.pendingLocal.splice(0);
            const canReplayLocal =
                queuedLocal.length > 0 &&
                entry.preHydrateText !== null &&
                entry.preHydrateText === hydratedText;

            if (canReplayLocal) {
                for (const batch of queuedLocal) {
                    applyLocalChangesToYText(
                        entry.doc,
                        entry.text,
                        batch,
                        LOCAL_ORIGIN,
                    );
                }
            }

            if (state && state.byteLength > 0) {
                entry.previewSpan = null;
                const currentDocText = entry.text.toJSON();
                const model = this.host.getModel(entry.path);
                if (model && !model.isDisposed()) {
                    setModelLfQuietly(
                        model,
                        this.host.eolLf,
                        this.withApplyingRemote,
                    );
                    if (normalizeLf(model.getValue()) !== currentDocText) {
                        replaceModelText(
                            model,
                            currentDocText,
                            this.withApplyingRemote,
                        );
                        if (this.host.isActiveModel(model)) {
                            this.host.onModelSynced(currentDocText);
                        }
                    }
                }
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
            if (!entry.disposed && entry.hydrateGen === gen) {
                entry.failed = true;
                entry.sessionBound = false;
                entry.preHydrateText = null;
                entry.pendingLocal.length = 0;
                if (this.host.alwaysOn) {
                    // Stay usable locally instead of permanently dropping edits.
                    entry.hydrated = true;
                }
            }
        }
    }

    private handleObservedDelta(
        relPath: string,
        delta: Y.YTextEvent['delta'],
        fullText: string,
    ): void {
        const entry = this.docs.get(relPath);
        if (entry) {
            entry.previewSpan = null;
        }
        const model = this.host.getModel(relPath);
        if (model && !model.isDisposed()) {
            applyYDeltaToModel(
                model,
                delta,
                fullText,
                this.host.eolLf,
                this.withApplyingRemote,
            );
            if (this.host.isActiveModel(model)) {
                this.host.onModelSynced(fullText);
            }
        }
        this.host.onRemoteContent(relPath, fullText);
        this.host.onDocChanged?.(relPath);
    }

    private wireEntryObservers(entry: RendererDocEntry): void {
        const { doc, text, undoManager } = entry;
        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (
                (origin === LOCAL_ORIGIN || origin === undoManager) &&
                this.host.isConnected() &&
                (!this.host.alwaysOn || entry.sessionBound)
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
    }

    private replaceEntryDoc(entry: RendererDocEntry): void {
        entry.undoManager.destroy();
        entry.doc.destroy();
        const doc = new Y.Doc();
        const text = doc.getText(CONTENT_KEY);
        const undoManager = new Y.UndoManager(text, {
            captureTimeout: DEFAULT_UNDO_CAPTURE_MS,
            trackedOrigins: new Set([LOCAL_ORIGIN]),
        });
        entry.doc = doc;
        entry.text = text;
        entry.undoManager = undoManager;
        this.wireEntryObservers(entry);
    }

    private shouldBindToSession(docKey: string): boolean {
        if (!this.host.isConnected()) {
            return false;
        }
        return this.host.isSessionDoc ? this.host.isSessionDoc(docKey) : true;
    }

    private rehydrateExistingForSession(entry: RendererDocEntry): void {
        entry.failed = false;
        entry.hydrated = false;
        entry.sessionBound = false;
        entry.preHydrateText = entry.text.toJSON();
        void this.hydrateDoc(entry);
    }

    private readonly withApplyingRemote = (fn: () => void): void => {
        this.applyingRemote = true;
        this.host.onApplyingRemoteChange?.(true);
        try {
            fn();
        } finally {
            this.applyingRemote = false;
            this.host.onApplyingRemoteChange?.(false);
        }
    };
}
