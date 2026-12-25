import { diffEdit, type SourceEdit } from '../textEdit';

/** A run of old lines and the new lines that replace it. */
interface Hunk {
    oldStart: number;
    oldEnd: number;
    newStart: number;
    newEnd: number;
}

/** Above this many line pairs, the changed lines are one hunk. */
const MAX_COMPARISONS = 4_000_000;

/** `text`'s lines, each with its line break. */
function splitLines(text: string): string[] {
    return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+/g) ?? [];
}

/** How many lines the two have in common from each pair of lines on. */
function commonLineCounts(a: string[], b: string[]): Uint32Array {
    const width = b.length + 1;
    const counts = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            counts[i * width + j] =
                a[i] === b[j]
                    ? counts[(i + 1) * width + j + 1] + 1
                    : Math.max(
                          counts[(i + 1) * width + j],
                          counts[i * width + j + 1],
                      );
        }
    }
    return counts;
}

function diffLines(a: string[], b: string[]): Hunk[] {
    if (a.length * b.length > MAX_COMPARISONS) {
        return [
            { newEnd: b.length, newStart: 0, oldEnd: a.length, oldStart: 0 },
        ];
    }
    const counts = commonLineCounts(a, b);
    const width = b.length + 1;
    const hunks: Hunk[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        const oldStart = i;
        const newStart = j;
        while ((i < a.length || j < b.length) && a[i] !== b[j]) {
            if (
                j === b.length ||
                (i < a.length &&
                    counts[(i + 1) * width + j] >= counts[i * width + j + 1])
            ) {
                i++;
            } else {
                j++;
            }
        }
        if (i > oldStart || j > newStart) {
            hunks.push({ newEnd: j, newStart, oldEnd: i, oldStart });
        }
        while (i < a.length && j < b.length && a[i] === b[j]) {
            i++;
            j++;
        }
    }
    return hunks;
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
    for (const hunk of diffLines(oldLines, newLines)) {
        offset += oldLines.slice(line, hunk.oldStart).join('').length;
        const removed = oldLines.slice(hunk.oldStart, hunk.oldEnd);
        const added = newLines.slice(hunk.newStart, hunk.newEnd);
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
        line = hunk.oldEnd;
    }
    return edits;
}
