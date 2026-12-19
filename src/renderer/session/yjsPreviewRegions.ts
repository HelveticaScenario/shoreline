/** The region where a model showing an uncommitted preview differs from its doc. */
export interface PreviewSpan {
    start: number;
    docEnd: number;
    modelEnd: number;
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

/** The owner of the previews this peer's own controls show. */
export const LOCAL_PREVIEW_OWNER = 'local';

/**
 * One control's uncommitted preview: the model shows `text` in place of the
 * doc's `[docStart, docEnd)`. A doc's regions are sorted and never overlap.
 */
export interface PreviewRegion {
    owner: string;
    docStart: number;
    docEnd: number;
    text: string;
}

/** A doc edit in old-doc offsets, as a `Y.Text` delta lists them. */
export interface DocEdit {
    startOffset: number;
    endOffset: number;
    text: string;
}

/** How much longer the model is than the doc over `region`. */
const growth = (r: PreviewRegion) => r.text.length - (r.docEnd - r.docStart);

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

/** Whether `edit` changes text a preview over `[start, end)` replaced, or lands strictly inside it. */
function touches(
    edit: { startOffset: number; endOffset: number },
    start: number,
    end: number,
): boolean {
    if (edit.startOffset === edit.endOffset) {
        return start === end
            ? edit.startOffset === start
            : edit.startOffset > start && edit.startOffset < end;
    }
    return edit.startOffset < end && edit.endOffset > start;
}

/**
 * The regions that outlast `edits` to the doc, moved to the new doc's
 * offsets. A region an edit touches is dropped: the doc's text replaces it.
 */
export function regionsAfterDocEdits(
    regions: readonly PreviewRegion[],
    edits: readonly DocEdit[],
): PreviewRegion[] {
    const kept: PreviewRegion[] = [];
    for (const r of regions) {
        if (edits.some((e) => touches(e, r.docStart, r.docEnd))) {
            continue;
        }
        let shift = 0;
        for (const e of edits) {
            if (e.endOffset <= r.docStart) {
                shift += e.text.length - (e.endOffset - e.startOffset);
            }
        }
        kept.push({
            ...r,
            docEnd: r.docEnd + shift,
            docStart: r.docStart + shift,
        });
    }
    return kept;
}

/**
 * The regions once `owner`'s preview makes the model `modelText`: the others
 * stay, and `owner`'s is wherever the model differs from them. Null when
 * `owner`'s change reaches or meets another owner's region, so the two can no
 * longer be told apart.
 */
export function regionsWithOwnerPreview(
    docText: string,
    regions: readonly PreviewRegion[],
    owner: string,
    modelText: string,
): PreviewRegion[] | null {
    const others = regions.filter((r) => r.owner !== owner);
    const span = computePreviewSpan(composePreview(docText, others), modelText);
    if (!span) {
        return others;
    }
    let shown = 0;
    let insertAt = 0;
    for (const r of others) {
        const start = r.docStart + shown;
        const end = start + r.text.length;
        // A change meeting another region could belong to either.
        if (span.start <= end && span.docEnd >= start) {
            return null;
        }
        if (end <= span.start) {
            shown += growth(r);
            insertAt += 1;
        }
    }
    const docStart = span.start - shown;
    const region: PreviewRegion = {
        docEnd: docStart + (span.docEnd - span.start),
        docStart,
        owner,
        text: modelText.slice(span.start, span.modelEnd),
    };
    return [...others.slice(0, insertAt), region, ...others.slice(insertAt)];
}

/** The regions moved `shift` characters by doc edits that all land before them. */
export function shiftRegions(
    regions: readonly PreviewRegion[],
    shift: number,
): PreviewRegion[] {
    return regions.map((r) => ({
        ...r,
        docEnd: r.docEnd + shift,
        docStart: r.docStart + shift,
    }));
}

/**
 * The regions left once `owner`'s lands in the doc, which then reads
 * `composePreview(docText, [owner's region])`.
 */
export function regionsAfterLanding(
    regions: readonly PreviewRegion[],
    owner: string,
): PreviewRegion[] {
    const landed = regions.find((r) => r.owner === owner);
    if (!landed) {
        return [...regions];
    }
    return regions
        .filter((r) => r !== landed)
        .map((r) =>
            r.docStart >= landed.docEnd
                ? {
                      ...r,
                      docEnd: r.docEnd + growth(landed),
                      docStart: r.docStart + growth(landed),
                  }
                : r,
        );
}

/**
 * Edits that turn the model from `oldModel` into `newModel`, both showing the
 * `kept` previews, without rewriting them: one edit per gap between previews,
 * in `oldModel` offsets. Null when `oldModel` does not show them where
 * `oldStarts` says.
 */
export function editsAroundPreviews(
    oldModel: string,
    oldStarts: readonly number[],
    newModel: string,
    newStarts: readonly number[],
    texts: readonly string[],
): { start: number; end: number; text: string }[] | null {
    const edits: { start: number; end: number; text: string }[] = [];
    let oldAt = 0;
    let newAt = 0;
    for (let i = 0; i <= texts.length; i += 1) {
        const oldEnd = i < texts.length ? oldStarts[i] : oldModel.length;
        const newEnd = i < texts.length ? newStarts[i] : newModel.length;
        if (
            i < texts.length &&
            oldModel.slice(oldEnd, oldEnd + texts[i].length) !== texts[i]
        ) {
            return null;
        }
        const span = computePreviewSpan(
            oldModel.slice(oldAt, oldEnd),
            newModel.slice(newAt, newEnd),
        );
        if (span) {
            edits.push({
                end: oldAt + span.docEnd,
                start: oldAt + span.start,
                text: newModel.slice(newAt + span.start, newAt + span.modelEnd),
            });
        }
        if (i < texts.length) {
            oldAt = oldEnd + texts[i].length;
            newAt = newEnd + texts[i].length;
        }
    }
    return edits;
}

/** Where each region's text starts in the model. */
export function modelStarts(regions: readonly PreviewRegion[]): number[] {
    let shown = 0;
    return regions.map((r) => {
        const start = r.docStart + shown;
        shown += growth(r);
        return start;
    });
}
