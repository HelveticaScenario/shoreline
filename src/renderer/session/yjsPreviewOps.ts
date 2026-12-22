import { normalizeLf } from '../../shared/sessionPaths';
import { closeRooms, writeWithRooms } from './literalRooms';
import type { RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';
import {
    rangeBetween,
    replaceModelText,
    setModelLfQuietly,
    type BindableTextModel,
} from './yjsModelOps';
import { applyPreviewEditsToModel, commitLocalPreview } from './yjsPreview';
import {
    composePreview,
    editsAroundPreviews,
    LOCAL_PREVIEW_OWNER,
    modelStarts,
    regionsAfterDocEdits,
    regionsAfterPreviewEdit,
    type DocEdit,
    type TextEdit,
} from './yjsPreviewRegions';

export interface PreviewOptions {
    /** The previewing control: a peer's lock id, or this peer's own controls. */
    owner?: string;
    /** Writes the edits to the model in place of a plain edit of each. */
    write?: () => void;
}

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
        const model = this.modelOf(relPath);
        return model
            ? normalizeLf(model.getValue())
            : (this.hydrated(relPath)?.text.toJSON() ?? null);
    }

    /**
     * Apply sequential range edits directly to `relPath`'s Monaco model as an
     * uncommitted live preview of `owner`'s control without touching `Y.Doc`
     * or `Y.UndoManager`. Returns true if applied to a hydrated bound model.
     */
    applyCodePreviewEdits(
        relPath: string,
        edits: readonly TextEdit[],
        { owner = LOCAL_PREVIEW_OWNER, write }: PreviewOptions = {},
    ): boolean {
        const entry = this.hydrated(relPath);
        const model = this.modelOf(relPath);
        if (!entry || !model) {
            return false;
        }
        if (edits.length === 0) {
            return true;
        }
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        const docText = entry.text.toJSON();
        entry.previewRegions = edits.reduce(
            (regions, edit) =>
                regionsAfterPreviewEdit(docText, regions, owner, edit),
            entry.previewRegions,
        );
        entry.literalRooms = writeWithRooms(
            model,
            entry.literalRooms,
            owner,
            edits,
            () => {
                if (write) {
                    this.withApplyingRemote(write);
                } else {
                    applyPreviewEditsToModel(
                        model,
                        edits,
                        this.withApplyingRemote,
                    );
                }
            },
        );
        this.notifyPreview(relPath, model);
        return true;
    }

    /** Drop `owner`'s previews from `relPath`'s model, keeping the others. */
    revertPreview(relPath: string, owner: string): void {
        const entry = this.hydrated(relPath);
        const model = this.modelOf(relPath);
        if (entry) {
            entry.literalRooms = closeRooms(
                model,
                entry.literalRooms,
                (o) => o === owner,
            );
        }
        if (!entry?.previewRegions.some((r) => r.owners.includes(owner))) {
            return;
        }
        const regions = entry.previewRegions;
        const starts = modelStarts(regions);
        const docText = entry.text.toJSON();
        const edits = regions.flatMap((r, i) =>
            r.owners.includes(owner)
                ? [
                      {
                          end: starts[i] + r.text.length,
                          start: starts[i],
                          text: docText.slice(r.docStart, r.docEnd),
                      },
                  ]
                : [],
        );
        entry.previewRegions = regions.filter((r) => !r.owners.includes(owner));
        if (model) {
            applyPreviewEditsToModel(
                model,
                edits.reverse(),
                this.withApplyingRemote,
            );
            this.notifyPreview(relPath, model);
        }
    }

    /**
     * Apply a remote change of `entry`'s doc, which then reads `docText`, to
     * `model` around the previews it shows: a preview the change does not
     * meet stays, and one it meets gives way to the doc. Returns the model's
     * new text.
     */
    applyDocEditsAroundPreviews(
        entry: RendererDocEntry,
        model: BindableTextModel,
        edits: readonly DocEdit[],
        docText: string,
    ): string {
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        const moved = regionsAfterDocEdits(entry.previewRegions, edits);
        const oldStarts = modelStarts(entry.previewRegions).filter(
            (_, i) => moved[i] !== null,
        );
        const kept = moved.filter((r) => r !== null);
        const next = composePreview(docText, kept);
        const modelEdits = editsAroundPreviews(
            normalizeLf(model.getValue()),
            oldStarts,
            next,
            modelStarts(kept),
            kept.map((r) => r.text),
        );
        entry.previewRegions = kept;
        this.withApplyingRemote(() => {
            model.applyEdits(
                modelEdits.map((e) => ({
                    forceMoveMarkers: false,
                    range: rangeBetween(model, e.start, e.end),
                    text: e.text,
                })),
            );
        });
        replaceModelText(model, next, this.withApplyingRemote);
        return next;
    }

    /**
     * Land this peer's previews (e.g. a finished slider drag) in `relPath`'s
     * `Y.Doc` as one undo step. Returns true when a hydrated doc and its
     * model agree on the result, false when there is no such pair.
     */
    syncLocalPreviewToYjs(relPath: string): boolean {
        const entry = this.hydrated(relPath);
        const model = this.modelOf(relPath);
        if (!entry || !model) {
            return false;
        }
        entry.literalRooms = closeRooms(
            model,
            entry.literalRooms,
            (owner) => owner === LOCAL_PREVIEW_OWNER,
        );
        if (commitLocalPreview(entry)) {
            this.host.onDocChanged(entry.path);
        }
        return true;
    }

    /** Reconcile a model back to its authoritative `Y.Doc` text. */
    resyncModel(relPath: string): void {
        const entry = this.hydrated(relPath);
        if (!entry) {
            return;
        }
        entry.previewRegions = [];
        this.closeIdleRooms(entry);
        const model = this.modelOf(relPath);
        const text = entry.text.toJSON();
        if (model && normalizeLf(model.getValue()) !== text) {
            replaceModelText(model, text, this.withApplyingRemote);
            if (this.host.isActiveModel(model)) {
                this.host.onModelSynced(text);
            }
            this.host.onRemoteContent(relPath, text);
        }
    }

    /** Close the rooms of controls `entry`'s model shows no preview of: those
     *  of `only`, or of every owner. */
    closeIdleRooms(entry: RendererDocEntry, only?: string): void {
        const { literalRooms, path, previewRegions } = entry;
        entry.literalRooms = closeRooms(
            this.modelOf(path),
            literalRooms,
            (owner) =>
                (only === undefined || owner === only) &&
                !previewRegions.some((r) => r.owners.includes(owner)),
        );
    }

    private hydrated(relPath: string): RendererDocEntry | null {
        const entry = this.docs.get(relPath);
        return entry && !entry.disposed && entry.hydrated ? entry : null;
    }

    private modelOf(relPath: string): BindableTextModel | null {
        const model = this.host.getModel(relPath);
        return model && !model.isDisposed() ? model : null;
    }

    private notifyPreview(relPath: string, model: BindableTextModel): void {
        const modelText = normalizeLf(model.getValue());
        if (this.host.isActiveModel(model)) {
            this.host.onModelSynced(modelText);
        }
        this.host.onRemoteContent(relPath, modelText);
    }
}
