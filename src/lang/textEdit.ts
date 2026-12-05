import type { SourceSpan } from './ast';

/** Text to put in place of a span. */
export interface SourceEdit extends SourceSpan {
    text: string;
}

/** A text once edited. */
export interface EditedText {
    text: string;
    /** The edits that were made, in order. */
    edits: readonly SourceEdit[];
    /** Where each edit's text is in the result. */
    spans: readonly SourceSpan[];
}

/** Makes `edits`, none over another, in `source`. */
export function applyEdits(
    source: string,
    edits: readonly SourceEdit[],
): EditedText {
    let text = '';
    let copied = 0;
    const ordered = edits.toSorted((a, b) => a.start - b.start);
    const spans: SourceSpan[] = [];
    for (const edit of ordered) {
        text += source.slice(copied, edit.start);
        spans.push({ end: text.length + edit.text.length, start: text.length });
        text += edit.text;
        copied = edit.end;
    }
    return { edits: ordered, spans, text: text + source.slice(copied) };
}

export function applyEdit(source: string, edit: SourceEdit): string {
    return applyEdits(source, [edit]).text;
}

/** Where what is at `offset` of the edited text was: an edit's is its start. */
export function offsetBefore(
    { edits, spans }: EditedText,
    offset: number,
): number {
    const at = spans.findLastIndex(({ start }) => start <= offset);
    if (at === -1) {
        return offset;
    }
    return offset < spans[at].end
        ? edits[at].start
        : edits[at].end + (offset - spans[at].end);
}

/**
 * Where `offset` is once `edits`, none over another, are made, or null when it
 * is in text that one replaces.
 */
export function offsetAfter(
    edits: readonly SourceEdit[],
    offset: number,
): number | null {
    return edits.some(({ end, start }) => start <= offset && offset < end)
        ? null
        : edits
              .filter(({ end }) => end <= offset)
              .reduce((at, edit) => at + growth(edit), offset);
}

/** How much longer `edit` makes the text. */
export function growth({ end, start, text }: SourceEdit): number {
    return text.length - (end - start);
}

/** `edit` as an edit of the text from `start` on. */
export function editWithin<T extends SourceSpan>(edit: T, start: number): T {
    return { ...edit, end: edit.end - start, start: edit.start - start };
}

/** The single edit turning `before` into `after`, or null if they match. */
export function diffEdit(before: string, after: string): SourceEdit | null {
    if (before === after) {
        return null;
    }
    let start = 0;
    const maxStart = Math.min(before.length, after.length);
    while (start < maxStart && before[start] === after[start]) {
        start++;
    }
    let endBefore = before.length;
    let endAfter = after.length;
    while (
        endBefore > start &&
        endAfter > start &&
        before[endBefore - 1] === after[endAfter - 1]
    ) {
        endBefore--;
        endAfter--;
    }
    return { end: endBefore, start, text: after.slice(start, endAfter) };
}
