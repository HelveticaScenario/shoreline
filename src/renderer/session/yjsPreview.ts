import { normalizeLf } from '../../shared/sessionPaths';
import { LOCAL_ORIGIN, type RendererDocEntry } from './yjsDocEntry';
import {
    applyLocalChangesToYText,
    type BindableTextModel,
    type LocalContentChange,
} from './yjsModelOps';

/** The region where a model showing an uncommitted preview differs from its doc. */
export interface PreviewSpan {
    start: number;
    docEnd: number;
    modelEnd: number;
}

export interface CodePreviewEdit {
    start: number;
    end: number;
    text: string;
}

export function computePreviewSpan(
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
 * clearing the preview. Returns whether the doc changed.
 */
export function commitPreviewText(
    entry: RendererDocEntry,
    modelText: string,
): boolean {
    entry.previewSpan = null;
    if (modelText === entry.text.toJSON()) {
        return false;
    }
    // Closing the capture group on both sides keeps a continuous drag one
    // atomic undo step, never merged with preceding typing.
    entry.undoManager.stopCapturing();
    applyModelDiff(entry, modelText);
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
        return;
    }
    // An edit touching the preview was typed against the preview text, so the
    // doc takes the model's text over the whole region that differs.
    const modelText = readModelText();
    if (modelText !== null) {
        applyModelDiff(entry, modelText);
    }
    entry.previewSpan = null;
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
