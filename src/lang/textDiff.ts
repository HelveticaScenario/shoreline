import { lcsGaps, matchedPairs } from './lcs';
import { diffEdit, type SourceEdit } from './textEdit';

/** The text of one from `from` to `to` that the other has from `a` to `b`. */
export interface Hunk {
    readonly from: number;
    readonly to: number;
    readonly a: number;
    readonly b: number;
}

const LINES = /[^\n]*\n|[^\n]+$/g;
/**
 * A number with a point is one, so its point is not a module's, and so is a
 * character of two code units, as a `Y.Text` cannot hold half of one.
 */
const TOKENS = /\d+\.\w*|[\w$]+|\s+|[^\w$\s]/gu;
const WORDS = /\d+\.\w*|[\w$]+|[^\w$\s]/gu;
const QUOTE = /^['"`]$/;

/** Where `whole` differs between the two texts, as closely as can be told. */
export function hunksOf(before: string, whole: Hunk, after: string): Hunk[] {
    return divide(whole, before, after, LINES).flatMap((hunk) =>
        divide(hunk, before, after, TOKENS),
    );
}

/** The edits turning `before` into `after`, a token at a time and in order. */
export function diffEdits(before: string, after: string): SourceEdit[] {
    const edit = diffEdit(before, after);
    if (!edit) {
        return [];
    }
    // Whole lines, so that no token is cut in two.
    const from = before.slice(0, edit.start).lastIndexOf('\n') + 1;
    const next = before.indexOf('\n', edit.end);
    const to = next === -1 ? before.length : next + 1;
    const b = to + after.length - before.length;
    return hunksOf(before, { a: from, b, from, to }, after).map((hunk) => ({
        end: hunk.to,
        start: hunk.from,
        text: after.slice(hunk.a, hunk.b),
    }));
}

/**
 * Where two layouts of the same code differ: in the quotes, and between words
 * that both have, so that no word reads as deleted and written again because a
 * line moved.
 */
export function layoutHunksOf(before: string, after: string): Hunk[] {
    const wordsOf = (text: string) =>
        Array.from(text.matchAll(WORDS), ({ 0: word, index }) => ({
            end: index + word.length,
            start: index,
            word: QUOTE.test(word) ? '"' : word,
        }));
    const [olds, news] = [wordsOf(before), wordsOf(after)];
    const hunks: Hunk[] = [];
    const add = (from: number, to: number, a: number, b: number) => {
        if (before.slice(from, to) !== after.slice(a, b)) {
            hunks.push({ a, b, from, to });
        }
    };
    let [from, a] = [0, 0];
    for (const { ci, li } of matchedPairs(
        news.length,
        olds.length,
        (each, old) => olds[old].word === news[each].word,
    )) {
        const [was, is] = [olds[li], news[ci]];
        add(from, was.start, a, is.start);
        add(was.start, was.end, is.start, is.end);
        [from, a] = [was.end, is.end];
    }
    add(from, before.length, a, after.length);
    return hunks;
}

function divide(
    whole: Hunk,
    before: string,
    after: string,
    pieces: RegExp,
): Hunk[] {
    const olds = before.slice(whole.from, whole.to).match(pieces) ?? [];
    const news = after.slice(whole.a, whole.b).match(pieces) ?? [];
    const startsOf = (all: readonly string[], first: number) => {
        const starts = [first];
        all.forEach((piece, i) => starts.push(starts[i] + piece.length));
        return starts;
    };
    const from = startsOf(olds, whole.from);
    const a = startsOf(news, whole.a);
    // In this order, what is kept lines up with the first of its like before:
    // the value before a deleted module, not the end of the module.
    return lcsGaps(news.length, olds.length, (j, i) => olds[i] === news[j]).map(
        ({ c, l }) => ({
            a: a[c.start],
            b: a[c.end],
            from: from[l.start],
            to: from[l.end],
        }),
    );
}
