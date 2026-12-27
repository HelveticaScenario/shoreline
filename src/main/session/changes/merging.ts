import { readPieces, type SourceSpan } from '@shoreline/lang';
import { type Change, growth, has, type State, textOf } from './changes';

const isSame = (one: Change, other: Change) =>
    one === other || has([one], other);

/** The changes from `i` on that two states do not share, in each of them. */
interface Unshared {
    readonly i: number;
    readonly was: readonly Change[];
    readonly is: readonly Change[];
    /** What plays from the first of them to the last, if there are any. */
    readonly span: SourceSpan | null;
}

/** What differs between the changes `before` and `after`. */
export function unsharedIn(
    before: readonly Change[],
    after: readonly Change[],
): Unshared {
    const least = Math.min(before.length, after.length);
    let i = 0;
    while (i < least && isSame(before[i], after[i])) {
        i++;
    }
    let last = 0;
    while (
        last < least - i &&
        isSame(before.at(-1 - last)!, after.at(-1 - last)!)
    ) {
        last++;
    }
    const [was, is] = [before, after].map((all) =>
        all.slice(i, all.length - last),
    );
    const both = [...was, ...is];
    return {
        i,
        is,
        span:
            both.length === 0
                ? null
                : {
                      end: Math.max(...both.map(({ to }) => to)),
                      start: Math.min(...both.map(({ from }) => from)),
                  },
        was,
    };
}

/** Where two states with the same text playing have other changes. */
interface Difference {
    /** Changes `i` up to `j` of one, and what are there in the other. */
    readonly i: number;
    readonly j: number;
    readonly cs: readonly Change[];
    /** What it replaces of the text of the first, and how much longer it is. */
    readonly span: SourceSpan;
    readonly growth: number;
    /** The statements that it is in, in what plays and in that text. */
    readonly played: SourceSpan;
    readonly live: SourceSpan;
}

/** `span` of a text, with the rest of the lines and statements that it is in. */
function wholeIn(source: string, span: SourceSpan): SourceSpan {
    let { end, start } = span;
    for (const piece of readPieces(source)) {
        if (piece.start <= span.end && span.start <= piece.end) {
            start = Math.min(start, piece.start);
            end = Math.max(end, piece.end);
        }
    }
    const after = source.indexOf('\n', end);
    return {
        end: after === -1 ? source.length : after,
        start: source.lastIndexOf('\n', start - 1) + 1,
    };
}

/** Where `is` differs from `was`, or null if it does not. */
function readDifference(was: State, is: State): Difference | null {
    const before = was.changes;
    const {
        i,
        is: cs,
        span: replaced,
        was: gone,
    } = unsharedIn(before, is.changes);
    if (!replaced) {
        return null;
    }
    const j = i + gone.length;
    const span = {
        end: replaced.end + growth(before.slice(0, j)),
        start: replaced.start + growth(before.slice(0, i)),
    };
    const [text, next] = [was, is].map(textOf);
    const more = next.length - text.length;
    const here = wholeIn(text, span);
    const there = wholeIn(next, { ...span, end: span.end + more });
    return {
        cs,
        growth: more,
        i,
        j,
        live: {
            end: Math.max(here.end, there.end - more),
            start: Math.min(here.start, there.start),
        },
        played: wholeIn(was.playing, replaced),
        span,
    };
}

/** What is known to be different in a state from another. */
const known = new WeakMap<State, WeakMap<State, Difference | null>>();

function know(was: State, is: State, each: Difference | null) {
    known.set(was, (known.get(was) ?? new WeakMap()).set(is, each));
    return each;
}

const differenceOf = (was: State, is: State): Difference | null =>
    known.get(was)?.has(is)
        ? known.get(was)!.get(is)!
        : know(was, is, readDifference(was, is));

/** A difference as it is where another before it is made too. */
function movedBy(
    { cs, growth: by, i, j }: Difference,
    each: Difference,
): Difference {
    const moved = ({ end, start }: SourceSpan) => ({
        end: end + by,
        start: start + by,
    });
    const more = cs.length - (j - i);
    return {
        ...each,
        i: each.i + more,
        j: each.j + more,
        live: moved(each.live),
        span: moved(each.span),
    };
}

/** Whether a whole statement is between two differences, in the text. */
const hasBetween = (was: State, first: Difference, last: Difference) =>
    /\n[^\s)\]}].*\n(?:.*\n)*[^\s)\]}]/.test(
        textOf(was).slice(
            first.span.end,
            Math.max(first.span.end, last.span.start),
        ),
    );

/**
 * Whether one difference from `was` is before another, with neither in a
 * statement that the other is in, or right beside it.
 */
function isBefore(was: State, first: Difference, last: Difference): boolean {
    return (
        first.j <= last.i &&
        (first.played.end < last.played.start ||
            (last.j > first.i && hasBetween(was, first, last))) &&
        first.live.end < last.live.start
    );
}

/** What was taken in `now`, less what an edit took from that, and what it added. */
function takenIn(was: State, after: State, now: State): readonly Change[] {
    const isKept =
        was.taken.length === after.taken.length &&
        was.taken.every((each, i) => isSame(each, after.taken[i]));
    return isKept
        ? now.taken
        : [
              ...now.taken.filter(
                  (each) => has(after.taken, each) || !has(was.taken, each),
              ),
              ...after.taken.filter((each) => !has(was.taken, each)),
          ];
}

/**
 * What an edit, which made `after` of `was`, leaves of `now`, where `now` has
 * something else in other statements only. Null if it has it in those that the
 * edit is in, or right beside them.
 */
export function mergedIn(was: State, after: State, now: State): State | null {
    const { playing } = was;
    if (after.playing !== playing || now.playing !== playing) {
        return null;
    }
    const [made, since] = [after, now].map((is) => differenceOf(was, is));
    if (!made || !since) {
        return { ...(made ? after : now), taken: takenIn(was, after, now) };
    }
    const [first, last] = isBefore(was, made, since)
        ? [made, since]
        : [since, made];
    if (last === made && !isBefore(was, since, made)) {
        return null;
    }
    const { changes } = was;
    const merged = {
        changes: [
            ...changes.slice(0, first.i),
            ...first.cs,
            ...changes.slice(first.j, last.i),
            ...last.cs,
            ...changes.slice(last.j),
        ],
        playing,
        taken: takenIn(was, after, now),
    };
    // Each is in the statements that it was in without the other.
    const next = movedBy(first, last);
    know(after, merged, first === made ? next : first);
    know(now, merged, first === made ? first : next);
    return merged;
}
