import { normalizeLf } from '../../shared/sessionPaths';
import { LOCAL_ORIGIN, type RendererDocEntry } from './yjsDocEntry';
import {
    applyLocalChangesToYText,
    type BindableTextModel,
    type LocalContentChange,
} from './yjsModelOps';
import {
    composePreview,
    computePreviewSpan,
    LOCAL_PREVIEW_OWNER,
    regionsAfterLanding,
    shiftRegions,
    type PreviewSpan,
} from './yjsPreviewRegions';

export interface CodePreviewEdit {
    start: number;
    end: number;
    text: string;
}

/** Forget `entry`'s previews: its model shows its doc. */
export function clearPreview(entry: RendererDocEntry): void {
    entry.previewSpan = null;
    entry.previewRegions = [];
}

/** Apply sequential offset edits to `model`, inside `withApplyingRemote` so listeners ignore them. */
export function applyPreviewEditsToModel(
    model: BindableTextModel,
    edits: readonly CodePreviewEdit[],
    withApplyingRemote: (fn: () => void) => void,
): void {
    withApplyingRemote(() => {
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
}

/** Replace the region where `entry`'s doc differs from `modelText` under `LOCAL_ORIGIN`. */
export function applyModelDiff(
    entry: RendererDocEntry,
    modelText: string,
): void {
    const span = computePreviewSpan(entry.text.toJSON(), modelText);
    if (!span) {
        return;
    }
    entry.doc.transact(() => {
        if (span.docEnd > span.start) {
            entry.text.delete(span.start, span.docEnd - span.start);
        }
        if (span.modelEnd > span.start) {
            entry.text.insert(
                span.start,
                modelText.slice(span.start, span.modelEnd),
            );
        }
    }, LOCAL_ORIGIN);
}

/**
 * Commit the model's text into `entry`'s doc as one undo step of its own,
 * keeping the previews of other peers' controls while the model shows
 * nothing else. Returns whether the doc changed.
 */
export function commitPreviewText(
    entry: RendererDocEntry,
    modelText: string,
): boolean {
    const docText = entry.text.toJSON();
    const regions =
        entry.previewRegions !== null &&
        composePreview(docText, entry.previewRegions) === modelText
            ? entry.previewRegions
            : [];
    const kept = regionsAfterLanding(regions, LOCAL_PREVIEW_OWNER);
    const target =
        kept.length > 0
            ? composePreview(
                  docText,
                  regions.filter((r) => r.owner === LOCAL_PREVIEW_OWNER),
              )
            : modelText;
    entry.previewRegions = kept;
    entry.previewSpan = computePreviewSpan(target, modelText);
    if (target === docText) {
        return false;
    }
    // Closing the capture group on both sides keeps a continuous drag one
    // atomic undo step, never merged with preceding typing.
    entry.undoManager.stopCapturing();
    applyModelDiff(entry, target);
    entry.undoManager.stopCapturing();
    entry.lastEditKind = null;
    return true;
}

/**
 * Apply local Monaco changes to a doc whose model shows a preview: changes
 * outside the preview map onto doc offsets, and a change touching it commits
 * the model's text over the whole differing region.
 */
export function applyLocalChangesAroundPreview(
    entry: RendererDocEntry,
    span: PreviewSpan,
    changes: readonly LocalContentChange[],
    readModelText: () => string | null,
): void {
    const delta = span.modelEnd - span.docEnd;
    const sorted = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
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
        applyLocalChangesToYText(entry.doc, entry.text, mapped, LOCAL_ORIGIN);
        entry.previewSpan = {
            docEnd: span.docEnd + shiftBefore,
            modelEnd: span.modelEnd + shiftBefore,
            start: span.start + shiftBefore,
        };
        entry.previewRegions =
            entry.previewRegions &&
            shiftRegions(entry.previewRegions, shiftBefore);
        return;
    }
    // An edit touching the preview was typed against the preview text, so the
    // doc takes the model's text over the whole region that differs.
    const modelText = readModelText();
    if (modelText !== null) {
        applyModelDiff(entry, modelText);
    }
    clearPreview(entry);
}

/** Apply local Monaco changes to a hydrated doc, mapping them around any preview the model shows. */
export function applyLocalChangesToEntry(
    entry: RendererDocEntry,
    changes: readonly LocalContentChange[],
    readModelText: () => string | null,
): void {
    if (entry.previewSpan !== null) {
        applyLocalChangesAroundPreview(
            entry,
            entry.previewSpan,
            changes,
            readModelText,
        );
    } else {
        applyLocalChangesToYText(entry.doc, entry.text, changes, LOCAL_ORIGIN);
    }
}
