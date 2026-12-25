import { normalizeLf } from '../../shared/sessionPaths';
import { releaseWidths, writeHoldingWidths } from './literalWidths';
import type { RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';
import {
    rangeBetween,
    replaceModelText,
    setModelLfQuietly,
    type BindableTextModel,
} from './yjsModelOps';
import {
    applyPreviewEditsToModel,
    commitLocalPreview,
    type LandingOptions,
} from './yjsPreview';
import {
    composePreview,
    editsAroundPreviews,
    isPanelPreviewOwner,
    LOCAL_PREVIEW_OWNER,
    modelStarts,
    regionsAfterDocEdits,
    regionsAfterPreviewEdit,
    showPreviewOf,
    type DocEdit,
    type TextEdit,
} from './yjsPreviewRegions';

/** How long a control let go of has to land its commit, before its preview is
 *  dropped. */
const RELEASE_GRACE_MS = 250;

export interface PreviewOptions {
    /** The previewing control: a peer's lock id or panel, or this peer's own
     *  controls. */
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
        clearTimeout(entry.settling.get(owner));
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
        entry.literalWidths = writeHoldingWidths(
            model,
            entry.literalWidths,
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

    /** `owner`'s control has been let go: drop its previews from `relPath`'s
     *  model unless they land, or it previews again, within the grace. */
    settlePreview(relPath: string, owner: string): void {
        const entry = this.hydrated(relPath);
        if (!entry) {
            return;
        }
        clearTimeout(entry.settling.get(owner));
        entry.settling.set(
            owner,
            setTimeout(
                () => this.revertPreview(entry, owner),
                RELEASE_GRACE_MS,
            ),
        );
    }

    /** Settle the previews of every peer's panel. */
    settlePanelPreviews(): void {
        for (const entry of this.docs.values()) {
            const { literalWidths, path, previewRegions } = entry;
            const owners = [
                ...literalWidths.map((r) => r.owner),
                ...previewRegions.flatMap((r) => r.owners),
            ];
            for (const owner of owners.filter(isPanelPreviewOwner)) {
                this.settlePreview(path, owner);
            }
        }
    }

    /** Drop `owner`'s previews from `entry`'s model, keeping the others. */
    private revertPreview(entry: RendererDocEntry, owner: string): void {
        const model = this.modelOf(entry.path);
        entry.literalWidths = releaseWidths(
            model,
            entry.literalWidths,
            (o) => o === owner,
        );
        const regions = entry.previewRegions;
        if (!showPreviewOf(regions, owner)) {
            return;
        }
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
            this.notifyPreview(entry.path, model);
        }
    }

    /**
     * Apply a remote change of `entry`'s doc, which then reads `docText`, to
     * `model` around the previews it shows: a preview the change does not
     * meet stays, and one it meets gives way to the doc, along with the widths
     * held for a control left with none. Returns the model's new text.
     */
    applyDocEditsAroundPreviews(
        entry: RendererDocEntry,
        model: BindableTextModel,
        edits: readonly DocEdit[],
        docText: string,
    ): string {
        setModelLfQuietly(model, this.host.eolLf, this.withApplyingRemote);
        const regions = entry.previewRegions;
        const moved = regionsAfterDocEdits(regions, edits);
        const oldStarts = modelStarts(regions).filter(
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
        entry.literalWidths = releaseWidths(
            model,
            entry.literalWidths,
            (owner) =>
                showPreviewOf(regions, owner) && !showPreviewOf(kept, owner),
        );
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
    syncLocalPreviewToYjs(relPath: string, options?: LandingOptions): boolean {
        const entry = this.hydrated(relPath);
        const model = this.modelOf(relPath);
        if (!entry || !model) {
            return false;
        }
        entry.literalWidths = releaseWidths(
            model,
            entry.literalWidths,
            (owner) => owner === LOCAL_PREVIEW_OWNER,
        );
        if (commitLocalPreview(entry, options)) {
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
        this.forgetPreviews(entry);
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

    /** Forget every preview of `entry` and the widths held for them. The
     *  model's text is the caller's to set. */
    forgetPreviews(entry: RendererDocEntry): void {
        entry.previewRegions = [];
        entry.literalWidths = releaseWidths(
            this.modelOf(entry.path),
            entry.literalWidths,
            () => true,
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
