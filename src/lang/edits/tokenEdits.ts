import { diffEdit, type SourceEdit } from '../textEdit';

/** Two texts further apart than this many tokens differ by one edit. */
const MAX_DISTANCE = 4000;

/** The words and the other visible characters of `text`. */
export function tokensOf(text: string): { start: number; text: string }[] {
    return Array.from(
        text.matchAll(/[\p{L}\p{N}_$]+|\S/gu),
        ({ 0: token, index }) => ({ start: index, text: token }),
    );
}

/**
 * The runs of elements two sequences of lengths `m` and `n` share when the
 * fewest are taken out or put in, in order, where `eq(i, j)` says whether
 * their elements match. Null when that takes more than `MAX_DISTANCE`. This
 * is Myers' diff, whose cost grows with how much differs.
 */
function commonRuns(
    m: number,
    n: number,
    eq: (i: number, j: number) => boolean,
): { i: number; j: number; length: number }[] | null {
    const max = Math.min(m + n, MAX_DISTANCE);
    // How far into the first sequence each diagonal `i - j` reaches, and how
    // far each did before every step.
    const reach = new Int32Array(2 * max + 3);
    const before: Int32Array[] = [];
    const startOf = (from: Int32Array, center: number, d: number, k: number) =>
        k === -d || (k !== d && from[center + k - 1] < from[center + k + 1])
            ? { from: k + 1, i: from[center + k + 1] }
            : { from: k - 1, i: from[center + k - 1] + 1 };
    for (let d = 0; d <= max; d++) {
        before.push(reach.slice(max - d, max + d + 3));
        for (let k = -d; k <= d; k += 2) {
            let { i } = startOf(reach, max + 1, d, k);
            while (i < m && i - k < n && eq(i, i - k)) {
                i++;
            }
            reach[max + 1 + k] = i;
            if (i < m || i - k < n) {
                continue;
            }
            const runs: { i: number; j: number; length: number }[] = [];
            let at = { i, k };
            for (let step = d; step >= 0; step--) {
                const start = startOf(before[step], step + 1, step, at.k);
                if (at.i > start.i) {
                    runs.push({
                        i: start.i,
                        j: start.i - at.k,
                        length: at.i - start.i,
                    });
                }
                at = { i: before[step][step + 1 + start.from], k: start.from };
            }
            return runs.reverse();
        }
    }
    return null;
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
 * The edits turning `before` into `after`, in order, each between the words
 * and other visible characters the two share. Whatever follows a place in the
 * code, such as the step a pattern plays, keeps it through these edits unless
 * its own text changes, however the lines around it are broken.
 */
export function tokenEdits(before: string, after: string): SourceEdit[] {
    if (before === after) {
        return [];
    }
    const a = tokensOf(before);
    const b = tokensOf(after);
    const isSame = (i: number, j: number) => a[i]?.text === b[j]?.text;
    const shorter = Math.min(a.length, b.length);
    // What the ends share is left alone, so that a word replaced by one like
    // its neighbour is not read as the neighbour moving.
    let head = 0;
    while (head < shorter && isSame(head, head)) {
        head++;
    }
    let tail = 0;
    while (
        tail < shorter - head &&
        isSame(a.length - 1 - tail, b.length - 1 - tail)
    ) {
        tail++;
    }
    const inner = commonRuns(
        a.length - head - tail,
        b.length - head - tail,
        (i, j) => isSame(head + i, head + j),
    );
    const runs = [
        { i: 0, j: 0, length: head },
        ...(inner ?? []).map(({ i, j, length }) => ({
            i: head + i,
            j: head + j,
            length,
        })),
        { i: a.length - tail, j: b.length - tail, length: tail },
    ];

    const edits: SourceEdit[] = [];
    let from = 0;
    let to = 0;
    const editUpTo = (nextFrom: number, nextTo: number): void => {
        const edit = changedPart(
            before.slice(from, nextFrom),
            after.slice(to, nextTo),
            from,
        );
        if (edit) {
            edits.push(edit);
        }
    };
    for (const { i, j, length } of runs) {
        for (let at = 0; at < length; at++) {
            const token = a[i + at];
            const { start } = b[j + at];
            editUpTo(token.start, start);
            from = token.start + token.text.length;
            to = start + token.text.length;
        }
    }
    editUpTo(before.length, after.length);
    return edits;
}
