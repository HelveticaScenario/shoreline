import { normalizeLf } from '../../shared/sessionPaths';
import { LOCAL_ORIGIN, type RendererDocEntry } from './yjsDocEntry';
import {
    applyLocalChangesToYText,
    rangeBetween,
    type BindableTextModel,
    type LocalContentChange,
} from './yjsModelOps';
import {
    growthOf,
    LOCAL_PREVIEW_OWNER,
    modelStarts,
    regionsAfterLanding,
    shiftRegion,
    textDiff,
    type PreviewRegion,
    type TextEdit,
} from './yjsPreviewRegions';

/** Apply sequential offset edits to `model`, inside `withApplyingRemote` so listeners ignore them. */
export function applyPreviewEditsToModel(
    model: BindableTextModel,
    edits: readonly TextEdit[],
    withApplyingRemote: (fn: () => void) => void,
): void {
    withApplyingRemote(() => {
        for (const { end, start, text } of edits) {
            model.applyEdits([
                {
                    forceMoveMarkers: false,
                    range: rangeBetween(model, start, end),
                    text,
                },
            ]);
        }
    });
}

/** Put the text of `landing`, some of `entry`'s regions, in its doc. */
function landRegions(
    entry: RendererDocEntry,
    landing: readonly PreviewRegion[],
): void {
    if (landing.length === 0) {
        return;
    }
    const docText = entry.text.toJSON();
    entry.doc.transact(() => {
        for (const r of [...landing].reverse()) {
            const diff = textDiff(docText.slice(r.docStart, r.docEnd), r.text);
            if (diff) {
                entry.text.delete(
                    r.docStart + diff.start,
                    diff.end - diff.start,
                );
                entry.text.insert(r.docStart + diff.start, diff.text);
            }
        }
    }, LOCAL_ORIGIN);
    entry.previewRegions = regionsAfterLanding(entry.previewRegions, landing);
}

export interface LandingOptions {
    /** Leave a preview that a peer's control shares as it is. */
    keepShared?: boolean;
}

/**
 * Land this peer's own previews in `entry`'s doc as one undo step, which a
 * gesture's formatting can still join. Other peers' previews stay
 * uncommitted. Returns whether the doc changed.
 */
export function commitLocalPreview(
    entry: RendererDocEntry,
    { keepShared = false }: LandingOptions = {},
): boolean {
    const landing = entry.previewRegions.filter(
        ({ owners }) =>
            owners.includes(LOCAL_PREVIEW_OWNER) &&
            !(keepShared && owners.length > 1),
    );
    if (landing.length === 0) {
        return false;
    }
    entry.undoManager.stopCapturing();
    landRegions(entry, landing);
    entry.lastEditKind = 'gesture';
    return true;
}

/**
 * Apply local Monaco changes, in offsets of the model before them, to a
 * hydrated doc. A preview a change reaches into was edited as the model
 * showed it, so its text lands first; changes map around the others.
 */
export function applyLocalChangesToEntry(
    entry: RendererDocEntry,
    changes: readonly LocalContentChange[],
): void {
    if (entry.previewRegions.length === 0) {
        applyLocalChangesToYText(entry.doc, entry.text, changes, LOCAL_ORIGIN);
        return;
    }
    entry.doc.transact(() => {
        const { previewRegions } = entry;
        const starts = modelStarts(previewRegions);
        landRegions(
            entry,
            previewRegions.filter((r, i) =>
                changes.some(
                    (c) =>
                        c.rangeOffset < starts[i] + r.text.length &&
                        c.rangeOffset + c.rangeLength > starts[i],
                ),
            ),
        );
        const regions = entry.previewRegions;
        const shownAt = modelStarts(regions);
        const isBefore = (i: number, c: LocalContentChange) =>
            shownAt[i] + regions[i].text.length <= c.rangeOffset;
        const mapped = changes.map((c) => ({
            ...c,
            rangeOffset:
                c.rangeOffset -
                growthOf(regions.filter((_, i) => isBefore(i, c))),
        }));
        applyLocalChangesToYText(entry.doc, entry.text, mapped, LOCAL_ORIGIN);
        entry.previewRegions = regions.map((r, i) =>
            shiftRegion(
                r,
                changes.reduce(
                    (shift, c) =>
                        isBefore(i, c)
                            ? shift
                            : shift +
                              normalizeLf(c.text).length -
                              c.rangeLength,
                    0,
                ),
            ),
        );
    }, LOCAL_ORIGIN);
}
