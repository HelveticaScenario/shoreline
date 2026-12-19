import { normalizeLf } from '../../shared/sessionPaths';
import type { RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';
import {
    replaceModelText,
    setModelLfQuietly,
    type BindableTextModel,
} from './yjsModelOps';
import {
    applyPreviewEditsToModel,
    clearPreview,
    commitPreviewText,
    type CodePreviewEdit,
} from './yjsPreview';
import {
    composePreview,
    computePreviewSpan,
    editsAroundPreviews,
    LOCAL_PREVIEW_OWNER,
    modelStarts,
    regionsAfterDocEdits,
    regionsWithOwnerPreview,
    type DocEdit,
} from './yjsPreviewRegions';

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
     * uncommitted live preview of `owner`'s control without touching `Y.Doc`
     * or `Y.UndoManager`. Returns true if applied to a hydrated bound model.
     */
    applyCodePreviewEdits(
        relPath: string,
        edits: readonly CodePreviewEdit[],
        owner = LOCAL_PREVIEW_OWNER,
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
        const docText = entry.text.toJSON();
        entry.previewSpan = computePreviewSpan(docText, modelText);
        entry.previewRegions =
            entry.previewRegions &&
            regionsWithOwnerPreview(
                docText,
                entry.previewRegions,
                owner,
                modelText,
            );
        this.notifyPreview(relPath, model, modelText);
        return true;
    }

    /**
     * Drop `owner`'s preview from `relPath`'s model, keeping the others; when
     * the previews cannot be told apart the model shows its doc again.
     */
    revertPreview(relPath: string, owner: string): void {
        const entry = this.docs.get(relPath);
        if (!entry || entry.disposed || !entry.hydrated) {
            return;
        }
        const regions = entry.previewRegions;
        if (regions === null) {
            this.resyncModel(relPath);
            return;
        }
        if (!regions.some((r) => r.owner === owner)) {
            return;
        }
        const rest = regions.filter((r) => r.owner !== owner);
        const docText = entry.text.toJSON();
        const next = composePreview(docText, rest);
        entry.previewRegions = rest;
        entry.previewSpan = computePreviewSpan(docText, next);
        const model = this.host.getModel(relPath);
        if (!model || model.isDisposed()) {
            return;
        }
        const span = computePreviewSpan(normalizeLf(model.getValue()), next);
        if (span) {
            applyPreviewEditsToModel(
                model,
                [
                    {
                        end: span.docEnd,
                        start: span.start,
                        text: next.slice(span.start, span.modelEnd),
                    },
                ],
                this.withApplyingRemote,
            );
            this.notifyPreview(relPath, model, next);
        }
    }

    /**
     * Apply a remote change of `entry`'s doc, which then reads `docText`, to
     * `model` around the previews it shows: a preview the change does not
     * touch stays, and one it touches gives way to the doc. Returns the
     * model's new text, or null when no preview stays.
     */
    applyDocEditsAroundPreviews(
        entry: RendererDocEntry,
        model: BindableTextModel,
        edits: readonly DocEdit[],
        docText: string,
    ): string | null {
        const regions = entry.previewRegions;
        if (entry.previewSpan === null || regions === null) {
            return null;
        }
        const kept = regionsAfterDocEdits(regions, edits);
        if (kept.length === 0) {
            return null;
        }
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        const oldModel = normalizeLf(model.getValue());
        const keptOwners = new Set(kept.map((r) => r.owner));
        const starts = modelStarts(regions);
        const oldStarts = regions.flatMap((r, i) =>
            keptOwners.has(r.owner) ? [starts[i]] : [],
        );
        const next = composePreview(docText, kept);
        const modelEdits = editsAroundPreviews(
            oldModel,
            oldStarts,
            next,
            modelStarts(kept),
            kept.map((r) => r.text),
        );
        if (modelEdits === null) {
            return null;
        }
        this.withApplyingRemote(() => {
            model.applyEdits(
                modelEdits.map((e) => {
                    const start = model.getPositionAt(e.start);
                    const end = model.getPositionAt(e.end);
                    return {
                        forceMoveMarkers: false,
                        range: {
                            endColumn: end.column,
                            endLineNumber: end.lineNumber,
                            startColumn: start.column,
                            startLineNumber: start.lineNumber,
                        },
                        text: e.text,
                    };
                }),
            );
        });
        if (normalizeLf(model.getValue()) !== next) {
            replaceModelText(model, next, this.withApplyingRemote);
        }
        entry.previewRegions = kept;
        entry.previewSpan = computePreviewSpan(docText, next);
        return next;
    }

    private notifyPreview(
        relPath: string,
        model: BindableTextModel,
        modelText: string,
    ): void {
        if (this.host.isActiveModel(model)) {
            this.host.onModelSynced(modelText);
        }
        (this.host.onPreviewContent ?? this.host.onRemoteContent)(
            relPath,
            modelText,
        );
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
        clearPreview(entry);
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
