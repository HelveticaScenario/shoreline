import { simpleDiffString } from 'lib0/diff';

/** A text edit in offsets of the text it applies to. */
export interface TextEdit {
    start: number;
    end: number;
    text: string;
}

/** The one edit that turns `from` into `to`, or null when they are equal. */
export function textDiff(from: string, to: string): TextEdit | null {
    if (from === to) {
        return null;
    }
    const { index, insert, remove } = simpleDiffString(from, to);
    return { end: index + remove, start: index, text: insert };
}

/** The owner of the previews this peer's own controls show. */
export const LOCAL_PREVIEW_OWNER = 'local';

const PANEL_OWNER = 'panel:';

/** The owner of the previews of a peer's EQ or keyframe panel, which holds no
 *  lock. */
export const panelPreviewOwner = (kind: string, index: number) =>
    `${PANEL_OWNER}${kind}:${index}`;

export const isPanelPreviewOwner = (owner: string) =>
    owner.startsWith(PANEL_OWNER);

/**
 * An uncommitted preview: the model shows `text` in place of the doc's
 * `[docStart, docEnd)`. A doc's regions are sorted and never meet, and the
 * model's text is always `composePreview` of its doc and regions. Controls
 * previewing the same text share one region, which lands or goes as a whole.
 */
export interface PreviewRegion {
    owners: readonly string[];
    docStart: number;
    docEnd: number;
    text: string;
}

/** Whether `regions` show a preview of `owner`'s control. */
export const showPreviewOf = (
    regions: readonly PreviewRegion[],
    owner: string,
) => regions.some((r) => r.owners.includes(owner));

/** A doc edit in old-doc offsets, as a `Y.Text` delta lists them. */
export interface DocEdit {
    startOffset: number;
    endOffset: number;
    text: string;
}

/** How much longer the model is than the doc over `regions`. */
export const growthOf = (regions: readonly PreviewRegion[]) =>
    regions.reduce(
        (sum, r) => sum + r.text.length - (r.docEnd - r.docStart),
        0,
    );

/** The model text `regions` show over `docText`. */
export function composePreview(
    docText: string,
    regions: readonly PreviewRegion[],
): string {
    let out = '';
    let at = 0;
    for (const r of regions) {
        out += docText.slice(at, r.docStart) + r.text;
        at = r.docEnd;
    }
    return out + docText.slice(at);
}

/** Where each region's text starts in the model. */
export function modelStarts(regions: readonly PreviewRegion[]): number[] {
    let shown = 0;
    return regions.map((r) => {
        const start = r.docStart + shown;
        shown += growthOf([r]);
        return start;
    });
}

export function shiftRegion(r: PreviewRegion, shift: number): PreviewRegion {
    return { ...r, docEnd: r.docEnd + shift, docStart: r.docStart + shift };
}

/**
 * The regions once `owner` previews `edit`, in model offsets, over them. An
 * edit meeting other regions joins them into one that all their owners share,
 * and a region that reads as the doc does is gone.
 */
export function regionsAfterPreviewEdit(
    docText: string,
    regions: readonly PreviewRegion[],
    owner: string,
    edit: TextEdit,
): PreviewRegion[] {
    const model = composePreview(docText, regions);
    if (model.slice(edit.start, edit.end) === edit.text) {
        return [...regions];
    }
    const starts = modelStarts(regions);
    const endOf = (i: number) => starts[i] + regions[i].text.length;
    const before = regions.filter((_, i) => endOf(i) < edit.start);
    const after = regions.filter((_, i) => starts[i] > edit.end);
    const metEnd = regions.length - after.length;
    const met = regions.slice(before.length, metEnd);
    const start =
        met.length > 0
            ? Math.min(edit.start, starts[before.length])
            : edit.start;
    const end =
        met.length > 0 ? Math.max(edit.end, endOf(metEnd - 1)) : edit.end;
    const shown = growthOf(before);
    const region: PreviewRegion = {
        docEnd: end - shown - growthOf(met),
        docStart: start - shown,
        owners: [...new Set([...met.flatMap((r) => r.owners), owner])],
        text:
            model.slice(start, edit.start) +
            edit.text +
            model.slice(edit.end, end),
    };
    const asDoc = docText.slice(region.docStart, region.docEnd) === region.text;
    return [...before, ...(asDoc ? [] : [region]), ...after];
}

/**
 * Each region moved to the new doc's offsets after `edits` to the doc, or
 * null for one an edit meets: the doc's text replaces it.
 */
export function regionsAfterDocEdits(
    regions: readonly PreviewRegion[],
    edits: readonly DocEdit[],
): Array<PreviewRegion | null> {
    return regions.map((r) => {
        let shift = 0;
        for (const e of edits) {
            if (e.startOffset <= r.docEnd && e.endOffset >= r.docStart) {
                return null;
            }
            if (e.endOffset < r.docStart) {
                shift += e.text.length - (e.endOffset - e.startOffset);
            }
        }
        return shiftRegion(r, shift);
    });
}

/** `regions` without those of `landed` (some of them) once their text is in the doc. */
export function regionsAfterLanding(
    regions: readonly PreviewRegion[],
    landed: readonly PreviewRegion[],
): PreviewRegion[] {
    return regions
        .filter((r) => !landed.includes(r))
        .map((r) =>
            shiftRegion(
                r,
                growthOf(landed.filter((l) => l.docStart < r.docStart)),
            ),
        );
}

/**
 * Edits that turn the model from `oldModel` into `newModel`, both showing the
 * `kept` previews, without rewriting them: at most one per gap between
 * previews, in `oldModel` offsets.
 */
export function editsAroundPreviews(
    oldModel: string,
    oldStarts: readonly number[],
    newModel: string,
    newStarts: readonly number[],
    texts: readonly string[],
): TextEdit[] {
    const edits: TextEdit[] = [];
    let oldAt = 0;
    let newAt = 0;
    for (let i = 0; i <= texts.length; i += 1) {
        const last = i === texts.length;
        const oldEnd = last ? oldModel.length : oldStarts[i];
        const newEnd = last ? newModel.length : newStarts[i];
        const diff = textDiff(
            oldModel.slice(oldAt, oldEnd),
            newModel.slice(newAt, newEnd),
        );
        if (diff) {
            edits.push({
                end: oldAt + diff.end,
                start: oldAt + diff.start,
                text: diff.text,
            });
        }
        if (!last) {
            oldAt = oldEnd + texts[i].length;
            newAt = newEnd + texts[i].length;
        }
    }
    return edits;
}
