import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import {
    createDocEntry,
    encodeEntryState,
    LOCAL_ORIGIN,
    REMOTE_ORIGIN,
    replaceDocParts,
    seedSoloEntry,
    wireEntryObservers,
    type RendererDocEntry,
} from './yjsDocEntry';
import { mergeHydrateState } from './yjsHydrateMerge';
import {
    applyLocalChangesToYText,
    applyYDeltaToModel,
    encodeRelPosFromText,
    renameDocEntries,
    replaceModelText,
    resolveRelPosInDoc,
    setModelLfQuietly,
    yDeltaToEditOps,
    type BindableTextModel,
    type LocalContentChange,
} from './yjsModelOps';
import { applyLocalChangesToEntry } from './yjsPreview';
import {
    composePreview,
    UNLOCKED_PREVIEW_OWNER,
    type TextEdit,
} from './yjsPreviewRegions';
import { YjsDocPreviews, type PreviewOptions } from './yjsPreviewOps';
import { YjsSessionAttach } from './yjsSessionAttach';
import { UndoGestures } from './yjsUndoGestures';
import type { YjsModelBindingHost } from './yjsModelBindingHost';

export type { YjsModelBindingHost } from './yjsModelBindingHost';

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
    private readonly gestures = new UndoGestures();

    private readonly previews: YjsDocPreviews;
    private readonly session: YjsSessionAttach;

    constructor(private readonly host: YjsModelBindingHost) {
        this.previews = new YjsDocPreviews(
            this.docs,
            host,
            this.withApplyingRemote,
        );
        this.session = new YjsSessionAttach(this.docs, host, (entry) => {
            void this.hydrateDoc(entry);
        });
    }

    getText(relPath: string): string | null {
        const entry = this.docs.get(relPath);
        return entry && !entry.disposed && entry.hydrated
            ? entry.text.toJSON()
            : null;
    }

    /** Current Monaco model text (including any uncommitted live control preview), or Yjs doc text. */
    getModelText(relPath: string): string | null {
        return this.previews.getModelText(relPath);
    }

    /** See `YjsDocPreviews.applyCodePreviewEdits`. */
    applyCodePreviewEdits(
        relPath: string,
        edits: readonly TextEdit[],
        options?: PreviewOptions,
    ): boolean {
        return this.previews.applyCodePreviewEdits(relPath, edits, options);
    }

    /** See `YjsDocPreviews.revertPreview`. */
    revertPreview(relPath: string, owner: string): void {
        this.previews.revertPreview(relPath, owner);
    }

    /** An unlocked control of a peer has settled in `relPath`, or in any doc:
     *  close the rooms of those whose preview is gone. */
    settleUnlockedPreviews(relPath?: string): void {
        for (const [path, entry] of this.docs) {
            if (relPath === undefined || path === relPath) {
                this.previews.closeIdleRooms(entry, UNLOCKED_PREVIEW_OWNER);
            }
        }
    }

    /** Ensure a renderer Y.Doc exists for `relPath` and seed/hydrate it. */
    ensureDoc(relPath: string): void {
        const shouldUseSession = this.session.shouldBindToSession(relPath);
        const existing = this.docs.get(relPath);
        if (existing && !existing.disposed) {
            if (
                shouldUseSession &&
                !existing.sessionBound &&
                !existing.hydrating
            ) {
                this.session.rehydrateExistingForSession(existing);
            }
            return;
        }
        const initialModel = this.host.getModel(relPath);
        const preHydrateText =
            initialModel && !initialModel.isDisposed()
                ? normalizeLf(initialModel.getValue())
                : null;
        // A background tab outside the session gets its Y.Doc with its Monaco
        // model: a doc seeded empty would overwrite the tab's content on
        // activation.
        if (!shouldUseSession && preHydrateText === null) {
            return;
        }
        const entry = createDocEntry(relPath, preHydrateText);

        this.wireEntryObservers(entry);

        this.docs.set(relPath, entry);
        if (shouldUseSession) {
            void this.hydrateDoc(entry);
        } else {
            seedSoloEntry(entry, preHydrateText);
        }
    }

    /**
     * Transition existing solo docs into a live multiplayer session
     * without destroying their `Y.Doc` or `Y.UndoManager` stack.
     */
    attachSession(): void {
        this.session.attachSession();
    }

    /**
     * Transition back to solo mode on session disconnect, keeping local `Y.Doc`
     * buffers and `Y.UndoManager` history intact.
     */
    detachSession(): void {
        this.session.detachSession();
    }

    /**
     * Encode full Yjs state of a hydrated buffer (used when seeding a new Host
     * session). When `expectedContent` is supplied, returns `null` if the local
     * doc is out of sync (e.g. a background buffer changed on disk).
     */
    encodeState(relPath: string, expectedContent?: string): Uint8Array | null {
        return encodeEntryState(this.docs.get(relPath), expectedContent);
    }

    /** Close the current `Y.UndoManager` capture group for `relPath`. */
    stopUndoCapturing(relPath: string): void {
        const entry = this.docs.get(relPath);
        if (entry && !entry.disposed) {
            entry.undoManager.stopCapturing();
            entry.lastEditKind = null;
        }
    }

    /** Run `fn` as part of a continuous UI gesture on `relPath`; see `UndoGestures.run`. */
    runInGesture(
        relPath: string,
        isContinuation: boolean,
        fn: () => void,
    ): void {
        this.gestures.run(this.docs.get(relPath), isContinuation, fn);
    }

    /** Re-key a tracked doc in place on file/folder rename without destroying its Y.Doc or UndoManager. */
    rename(oldRel: string, newRel: string): void {
        const moved = renameDocEntries(this.docs, oldRel, newRel, (entry) =>
            this.disposeEntry(entry),
        );
        this.session.resendRenamed(moved);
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
                if (this.host.isConnected() && wasSessionBound) {
                    this.host.closeFile(rel);
                }
            }
        }
    }

    /** See `YjsDocPreviews.syncLocalPreviewToYjs`. */
    syncLocalPreviewToYjs(relPath: string): boolean {
        return this.previews.syncLocalPreviewToYjs(relPath);
    }

    /** Reconcile a model back to its authoritative `Y.Doc` text (e.g. after a rejected local drag preview). */
    resyncModel(relPath: string): void {
        this.previews.resyncModel(relPath);
    }

    /** Force a Monaco model to match its Yjs doc and previews if already hydrated. */
    attachModel(relPath: string, model: BindableTextModel): void {
        if (model.isDisposed()) {
            return;
        }
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        this.ensureDoc(relPath);
        const entry = this.docs.get(relPath);
        if (entry && !entry.disposed) {
            if (entry.hydrated) {
                const docText = entry.text.toJSON();
                const text = composePreview(docText, entry.previewRegions);
                if (normalizeLf(model.getValue()) !== text) {
                    replaceModelText(model, text, this.withApplyingRemote);
                    if (this.host.isActiveModel(model)) {
                        this.host.onModelSynced(text);
                    }
                }
            } else if (!entry.hydrating) {
                this.session.settleFromModel(entry);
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
        if (this.applyingRemote || changes.length === 0) {
            return;
        }
        this.ensureDoc(relPath);
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed) {
            return;
        }
        if (!entry.hydrated) {
            entry.pendingLocal.push(changes);
            return;
        }
        this.gestures.noteLocalEdit(entry);
        applyLocalChangesToEntry(entry, changes);
        const model = this.host.getModel(relPath);
        if (model && !this.host.isActiveModel(model)) {
            // The editor reports changes only of the buffer it shows.
            this.host.onRemoteContent(relPath, normalizeLf(model.getValue()));
        }
        this.host.onDocChanged(entry.path);
    }

    /** Apply an incoming remote Yjs update only if `relPath` is currently tracked. */
    applyRemoteUpdate(relPath: string, update: Uint8Array): void {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed) {
            return;
        }
        const bytes =
            update instanceof Uint8Array ? update : new Uint8Array(update);
        if (!entry.hydrated || entry.hydrating) {
            entry.pendingRemote.push(bytes);
            return;
        }
        Y.applyUpdate(entry.doc, bytes, REMOTE_ORIGIN);
    }

    /** Undo only the local user's last edit batch on `relPath`, which is the drag they are in while one shows. */
    undo(relPath: string): boolean {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return false;
        }
        this.syncLocalPreviewToYjs(relPath);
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
        entry.previewRegions = [];
        this.previews.closeIdleRooms(entry);
        entry.disposed = true;
        entry.hydrateGen += 1;
        entry.undoManager.destroy();
        entry.doc.destroy();
    }

    private async hydrateDoc(entry: RendererDocEntry): Promise<void> {
        const gen = ++entry.hydrateGen;
        entry.hydrating = true;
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
                localDiffToPush = mergeHydrateState(entry, state, () =>
                    this.replaceEntryDoc(entry),
                );
            }
            entry.hydrated = true;
            entry.hydrating = false;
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
                entry.previewRegions = [];
                this.previews.closeIdleRooms(entry);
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
            this.host.onDocChanged(entry.path, true);
        } catch {
            if (!entry.disposed && entry.hydrateGen === gen) {
                entry.sessionBound = false;
                this.session.settleFromModel(entry);
                entry.preHydrateText = null;
            }
        } finally {
            if (entry.hydrateGen === gen) {
                entry.hydrating = false;
            }
        }
    }

    private handleObservedDelta(
        relPath: string,
        delta: Y.YTextEvent['delta'],
        fullText: string,
    ): void {
        const entry = this.docs.get(relPath);
        if (!entry) {
            return;
        }
        const model = this.host.getModel(relPath);
        let shown = fullText;
        if (model && !model.isDisposed()) {
            if (entry.previewRegions.length > 0) {
                shown = this.previews.applyDocEditsAroundPreviews(
                    entry,
                    model,
                    yDeltaToEditOps(delta),
                    fullText,
                );
            } else {
                applyYDeltaToModel(
                    model,
                    delta,
                    fullText,
                    this.host.eolLf,
                    this.withApplyingRemote,
                );
            }
            if (this.host.isActiveModel(model)) {
                this.host.onModelSynced(shown);
            }
        } else {
            entry.previewRegions = [];
        }
        this.previews.closeIdleRooms(entry);
        this.host.onRemoteContent(relPath, shown);
        this.host.onDocChanged(relPath);
    }

    private wireEntryObservers(entry: RendererDocEntry): void {
        wireEntryObservers(entry, {
            onRemoteDelta: (relPath, delta, fullText) =>
                this.handleObservedDelta(relPath, delta, fullText),
            sendUpdate: (relPath, update) =>
                this.host.sendUpdate(relPath, update),
            shouldSend: () => this.host.isConnected() && entry.sessionBound,
        });
    }

    private replaceEntryDoc(entry: RendererDocEntry): void {
        replaceDocParts(entry);
        this.wireEntryObservers(entry);
    }

    private readonly withApplyingRemote = (fn: () => void): void => {
        this.applyingRemote = true;
        this.host.onApplyingRemoteChange(true);
        try {
            fn();
        } finally {
            this.applyingRemote = false;
            this.host.onApplyingRemoteChange(false);
        }
    };
}
