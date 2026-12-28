import { isTakenBack, type Written } from './backlog';
import {
    type Change,
    has,
    overlap,
    rediff,
    type State,
    textOf,
} from './changes';
import { type Place, placesOf } from './places';
import { give, isSeparator } from './telling';

/** From where to where of what plays. */
export type Stretch = Pick<Change, 'from' | 'to'>;

/** Whether some code only comments out what comes after it. */
export const isCommentMark = (text: string) => text.trim() === '//';

/** Whether the performer of a change had already cut all it does, in `cs`. */
const isCut = (cs: readonly Change[], change: Change): boolean =>
    cs.reduce(
        (at, { from, owner, to }) =>
            owner === change.owner && from <= at ? Math.max(at, to) : at,
        change.from,
    ) >= change.to;

/**
 * A change that only adds to what plays there, or only takes some of it out, as
 * only what it adds or takes.
 */
function leastOf(change: Change, playing: string): Change {
    const { from, text, to } = change;
    const was = playing.slice(from, to);
    if (text.startsWith(was)) {
        return { ...change, from: to, text: text.slice(was.length) };
    }
    if (text.endsWith(was)) {
        return { ...change, text: text.slice(0, -was.length), to: from };
    }
    return was.startsWith(text)
        ? { ...change, from: from + text.length, text: '' }
        : was.endsWith(text)
          ? { ...change, text: '', to: to - text.length }
          : change;
}

/** Whether code that plays in a stretch is in none of `others`. */
function hasMoreThan(
    others: readonly Stretch[],
    playing: string,
    { from, to }: Stretch,
): boolean {
    for (let at = from; at < to; at++) {
        const isIn = others.some((each) => each.from <= at && at < each.to);
        if (!isIn && !isSeparator(playing[at])) {
            return true;
        }
    }
    return false;
}

/** Whether an edit wrote any of what `was` did, where that is at `at`. */
function isTyped(
    live: string,
    { start, text }: Written,
    was: Change,
    at: number,
): boolean {
    const part = live.slice(
        Math.max(at, start),
        Math.min(at + was.text.length, start + text.length),
    );
    return !isSeparator(part) || (part !== '' && isCommentMark(was.text));
}

/** Whether a stretch has any of a change in it, or is right beside it if empty. */
const isOn = (each: Place, at: number, end: number) =>
    at === end
        ? each.start <= at && at <= each.end
        : each.start < end && at < each.end;

/**
 * Whether what `was` wrote is anywhere in what its author wrote anew, but as
 * what the edit wrote. Looking there takes long after an edit to many lines.
 */
function canBeBack(
    state: State,
    was: Change,
    made: Written,
    old: readonly Change[],
): boolean {
    const live = textOf(state);
    const news = placesOf(state.changes).filter(
        ({ change }) => change.owner === made.author && !has(old, change),
    );
    const isWritten = !isTakenBack(made) && made.text !== '';
    let at = live.indexOf(was.text);
    while (at !== -1) {
        const end = at + was.text.length;
        const place = at;
        if (
            news.some((each) => isOn(each, place, end)) &&
            !(isWritten && isTyped(live, made, was, at))
        ) {
            return true;
        }
        at = at < live.length ? live.indexOf(was.text, at + 1) : -1;
    }
    return false;
}

/**
 * `state` with changes in a row, of which some are new, told as `was` if they do
 * what it did. `gone` is what was replaced of the code that plays.
 */
export function withBack(
    state: State,
    was: Change,
    made: Written,
    old: readonly Change[],
    gone: readonly Stretch[],
): State {
    const { changes, playing } = state;
    const isDeletion = !isTakenBack(made) && made.text === '';
    const isTakenOut = isDeletion && old.some((each) => !has(changes, each));
    if (!canBeBack(state, was, made, old)) {
        return state;
    }
    for (let i = changes.length - 1; i >= 0; i--) {
        // Deleting `, 3` before a `, 2` they added is changing `3` to `2`.
        const prior = playing.slice(changes[i - 1]?.to ?? 0, changes[i].from);
        const lead = isDeletion ? overlap(prior, was.text) : 0;
        let hasNew = false;
        for (let j = i; changes[j]?.owner === made.author; j++) {
            hasNew ||= !has(old, changes[j]);
            for (const length of hasNew ? new Set([0, lead]) : []) {
                const told = toldAs(state, [i, j + 1], was, made, {
                    gone,
                    isTakenOut,
                    lead: length,
                    old,
                });
                if (told !== state) {
                    return told;
                }
            }
        }
    }
    return state;
}

/**
 * `state` with changes `i` up to `j`, and the `lead` characters before them that
 * play, told as `was` and what their author added or deleted before and after
 * it. Left as it is where they are both, as code that plays is told as moved
 * past `was` then, where more would be replaced than what is `gone` and what the
 * changes replace, or where their author typed what `was` did, unless
 * `isTakenOut`: they deleted what someone added to it.
 */
function toldAs(
    state: State,
    [i, j]: readonly [number, number],
    was: Change,
    made: Written,
    {
        gone,
        isTakenOut,
        lead,
        old,
    }: {
        gone: readonly Stretch[];
        isTakenOut: boolean;
        lead: number;
        old: readonly Change[];
    },
): State {
    const { author, start, text } = made;
    const isUndo = isTakenBack(made);
    const { playing } = state;
    const live = textOf(state);
    const run = placesOf(state.changes).slice(i, j);
    const [one, other] = [run[0], run.at(-1)!];
    const from = Math.min(one.change.from - lead, was.from);
    const to = Math.max(other.change.to, was.to);
    const first = one.start - (one.change.from - from);
    const last = other.end + (to - other.change.to);
    const isEntryBack =
        isUndo && !text.includes('\n') && !was.text.includes('\n');
    const seams = [
        first,
        ...run.flatMap((each) => [each.start, each.end]),
        last,
        // Lines and entries typed beside it are apart from it.
        ...(isEntryBack || /^(?:\n|\s*,)/.test(text) ? [start] : []),
        ...(isEntryBack || /(?:\n|,\s*)$/.test(text)
            ? [start + text.length]
            : []),
    ];
    const replaced = [...run.map(({ change }) => change), ...gone];
    const isSeam = (at: number) =>
        seams.some((seam) =>
            isSeparator(live.slice(Math.min(seam, at), Math.max(seam, at))),
        );
    for (let at = first; at + was.text.length <= last; at++) {
        const end = at + was.text.length;
        if (!live.startsWith(was.text, at)) {
            continue;
        }
        const [before, after] = [
            { from, owner: author, text: live.slice(first, at), to: was.from },
            { from: was.to, owner: author, text: live.slice(end, last), to },
        ].map((each) =>
            each.text === playing.slice(each.from, each.to)
                ? []
                : [leastOf(each, playing)],
        );
        const isApart =
            (before.length === 0 || isSeam(at)) &&
            (after.length === 0 || isSeam(end));
        const isEdited = run.some(
            (each) => !has(old, each.change) && isOn(each, at, end),
        );
        if (!isApart || !isEdited) {
            continue;
        }
        const added = [...before, ...after];
        const hasMore = added.length > 0;
        let isBack: boolean;
        if (isUndo) {
            // With code where it was, a deletion is not what is there.
            isBack = !hasMore || !isSeparator(was.text);
        } else if (text === '') {
            // What deleting left is where it was deleted from.
            isBack = (isTakenOut || hasMore) && at <= start && start <= end;
        } else {
            // Space and commas typed there are not what was.
            isBack =
                hasMore &&
                !isSeparator(was.text) &&
                !isTyped(live, made, was, at);
        }
        const isMixed =
            added.some((each) => each.from < each.to && !isCut(old, each)) &&
            added.some((each) => each.text !== '');
        // `was` can read as code that plays, such as what it became.
        const replacesMore = added.some((each) =>
            hasMoreThan(replaced, playing, each),
        );
        if (!isBack || isMixed || replacesMore) {
            continue;
        }
        const told = rediff(
            state,
            [i, j],
            [from, to],
            [...before, { ...was, owner: author }, ...after],
        );
        if (told !== state) {
            return give(told, i + before.length, was.owner);
        }
    }
    return state;
}
