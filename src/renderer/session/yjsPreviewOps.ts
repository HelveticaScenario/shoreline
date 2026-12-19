import { normalizeLf } from '../../shared/sessionPaths';
import type { RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';
import { replaceModelText, setModelLfQuietly } from './yjsModelOps';
import {
    applyPreviewEditsToModel,
    commitPreviewText,
    computePreviewSpan,
    type CodePreviewEdit,
} from './yjsPreview';

/**
 * Uncommitted live control previews: edits shown in a Monaco model without
 * touching its `Y.Doc`, then committed as one undo step or reverted.
 */
export class YjsDocPreviews {
    constructor(
        private readonly docs: ReadonlyMap<string, RendererDocEntry>,
        private readonly host: YjsModelBindingHost,
        private readonly withApplyingRemote: (fn: () => void) => void,
    ) {}

    /** Current Monaco model text (including any uncommitted live control preview), or Yjs doc text. */
    getModelText(relPath: string): string | null {
        const model = this.host.getModel(relPath);
        if (model && !model.isDisposed()) {
            return normalizeLf(model.getValue());
        }
        const entry = this.docs.get(relPath);
        return entry && !entry.disposed && entry.hydrated
            ? entry.text.toJSON()
            : null;
    }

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
        applyPreviewEditsToModel(model, edits, this.withApplyingRemote);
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
        if (commitPreviewText(entry, normalizeLf(model.getValue()))) {
            this.host.onDocChanged?.(entry.path);
        }
        return true;
    }

    /** Reconcile a model back to its authoritative `Y.Doc` text. */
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
}
