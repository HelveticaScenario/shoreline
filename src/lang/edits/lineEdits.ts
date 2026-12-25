import { lcsGaps } from '../lcs';
import { diffEdit, type SourceEdit } from '../textEdit';

/** Above this many line pairs, the changed lines are one hunk. */
const MAX_COMPARISONS = 4_000_000;

/** `text`'s lines, each with its line break. */
function splitLines(text: string): string[] {
    return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+/g) ?? [];
}

/** Where the lines `a` and `b` differ. */
function diffLines(a: string[], b: string[]) {
    return a.length * b.length > MAX_COMPARISONS
        ? [{ c: { end: a.length, start: 0 }, l: { end: b.length, start: 0 } }]
        : lcsGaps(a.length, b.length, (i, j) => a[i] === b[j]);
}

/** Whether `offset` is inside a CRLF or a surrogate pair. */
function splitsCharacter(text: string, offset: number): boolean {
    return /^(?:\r\n|[\uD800-\uDBFF][\uDC00-\uDFFF])$/.test(
        text.slice(Math.max(0, offset - 1), offset + 1),
    );
}

/** The edit turning `before`, found at `offset`, into `after`. */
function changedPart(
    before: string,
    after: string,
    offset: number,
): SourceEdit | null {
    const edit = diffEdit(before, after);
    if (!edit) {
        return null;
    }
    let { end, start, text } = edit;
    if (splitsCharacter(before, start) || splitsCharacter(after, start)) {
        start--;
        text = before[start] + text;
    }
    const afterEnd = after.length - (before.length - end);
    if (splitsCharacter(before, end) || splitsCharacter(after, afterEnd)) {
        text += before[end];
        end++;
    }
    return { end: end + offset, start: start + offset, text };
}

/**
 * The edits turning `before` into `after`, in order, each inside lines that
 * differ.
 */
export function lineEdits(before: string, after: string): SourceEdit[] {
    const a = splitLines(before);
    const b = splitLines(after);
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) {
        head++;
    }
    let tail = 0;
    while (
        tail < a.length - head &&
        tail < b.length - head &&
        a[a.length - 1 - tail] === b[b.length - 1 - tail]
    ) {
        tail++;
    }
    const oldLines = a.slice(head, a.length - tail);
    const newLines = b.slice(head, b.length - tail);

    const edits: SourceEdit[] = [];
    const push = (oldText: string, newText: string, offset: number): void => {
        const edit = changedPart(oldText, newText, offset);
        if (edit) {
            edits.push(edit);
        }
    };
    let offset = a.slice(0, head).join('').length;
    let line = 0;
    for (const { c, l } of diffLines(oldLines, newLines)) {
        offset += oldLines.slice(line, c.start).join('').length;
        const removed = oldLines.slice(c.start, c.end);
        const added = newLines.slice(l.start, l.end);
        if (removed.length === added.length) {
            let at = offset;
            removed.forEach((oldLine, i) => {
                push(oldLine, added[i], at);
                at += oldLine.length;
            });
        } else {
            push(removed.join(''), added.join(''), offset);
        }
        offset += removed.join('').length;
        line = c.end;
    }
    return edits;
}
