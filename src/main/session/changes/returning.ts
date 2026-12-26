import type { Written } from './backlog';
import {
    type Change,
    has,
    isAlike,
    overlap,
    retell,
    type State,
    textOf,
} from './changes';
import { readPatch } from './patches';
import { placesOf } from './places';
import { waysOf } from './recalling';
import { give, isSeparator } from './telling';

/**
 * `now`, which an edit to `before` left, with every change that its author took
 * from someone and that is there again given back: one that they undid, or that
 * they wrote beside and are done with. One that they typed again is theirs.
 */
export function givenBack(before: State, now: State, made: Written): State {
    const own = before.changes
        .filter(({ owner }) => owner === made.author)
        .flatMap((change) => waysOf(before.playing, change));
    const live = textOf(now);
    // Whoever types in it holds it until what they typed parses, and whoever
    // deletes some of what it takes to parse holds what is left.
    const isBroken =
        made.kind !== 'undo' &&
        readPatch(live).broken.some(
            ({ end, start }) => start <= made.start && made.start <= end,
        );
    const gone = [...before.changes, ...cutFrom(before, made)];
    const isUncommented = ({ from, text, to }: Change) =>
        text === '' &&
        made.text !== '' &&
        isMark(before.playing.slice(from, to));
    const canBeBack = (was: Change) =>
        !isBroken &&
        live.includes(was.text) &&
        (made.kind === 'undo' ||
            ((was.text.trim() !== '' || isUncommented(was)) &&
                !own.some((each) => isAlike(each, was))));
    const back = [...wholeLast(before.taken), ...before.changes]
        .filter((was) => was.owner !== made.author && canBeBack(was))
        .reduceRight(
            (next, was) => withBack(next, was, made, before.changes, gone),
            now,
        );
    return isBroken ? back : withDeletions(before, back, made);
}

/**
 * Changes that were taken, each after what is only the start or the end of it.
 * The later ones are given back first.
 */
const wholeLast = (taken: readonly Change[]): readonly Change[] =>
    taken.reduce<readonly Change[]>((all, was) => {
        const last = all.at(-1);
        const isPart =
            last?.owner === was.owner &&
            last.from === was.from &&
            last.to === was.to &&
            (last.text.startsWith(was.text) || last.text.endsWith(was.text));
        return all.toSpliced(isPart ? -1 : all.length, 0, was);
    }, []);

/**
 * `now` with each deletion of someone else's that an edit left as it was theirs
 * again: what it deletes was not there for the edit's author to delete.
 */
const withDeletions = (before: State, now: State, { author }: Written): State =>
    now.changes.reduce((next, change, k) => {
        const was =
            change.owner === author &&
            change.text === '' &&
            !has(before.changes, change) &&
            before.changes.find((each) => isAlike(each, change));
        return was ? give(next, k, was.owner) : next;
    }, now);

/** Whether some code only comments out what comes after it. */
const isMark = (text: string) => text.trim() === '//';

/** From where to where of what plays. */
type Stretch = Pick<Change, 'from' | 'to'>;

/** What plays of the code that an edit replaces. */
function cutFrom(state: State, { end, start }: Written): Stretch[] {
    const places = placesOf(state.changes);
    return [...places, null]
        .map((next, k) => {
            const prior = places[k - 1];
            const shift = (prior?.end ?? 0) - (prior?.change.to ?? 0);
            return {
                from: Math.max(start, prior?.end ?? 0) - shift,
                to: Math.min(end, next?.start ?? end) - shift,
            };
        })
        .filter(({ from, to }) => from < to);
}

/** Whether the performer of a change had already cut all it does, in `cs`. */
const isCut = (cs: readonly Change[], change: Change): boolean =>
    cs.reduce(
        (at, { from, owner, to }) =>
            owner === change.owner && from <= at ? Math.max(at, to) : at,
        change.from,
    ) >= change.to;

/** A change that only adds to what plays there, as only what it adds. */
function leastOf(change: Change, playing: string): Change {
    const { from, text, to } = change;
    const was = playing.slice(from, to);
    if (text.startsWith(was)) {
        return { ...change, from: to, text: text.slice(was.length) };
    }
    return text.endsWith(was)
        ? { ...change, text: text.slice(0, -was.length), to: from }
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

/**
 * `state` with changes in a row, of which some are new, told as `was` if they do
 * what it did. `gone` is what was replaced of the code that plays.
 */
function withBack(
    state: State,
    was: Change,
    made: Written,
    old: readonly Change[],
    gone: readonly Stretch[],
): State {
    const { changes, playing } = state;
    const isDeletion = made.kind !== 'undo' && made.text === '';
    const isTakenOut = isDeletion && old.some((each) => !has(changes, each));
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
    { author, kind, start, text }: Written,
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
    const { playing } = state;
    const live = textOf(state);
    const run = placesOf(state.changes).slice(i, j);
    const [one, other] = [run[0], run.at(-1)!];
    const from = Math.min(one.change.from - lead, was.from);
    const to = Math.max(other.change.to, was.to);
    const first = one.start - (one.change.from - from);
    const last = other.end + (to - other.change.to);
    const seams = [
        first,
        ...run.flatMap((each) => [each.start, each.end]),
        last,
        // Lines typed above or below it are apart from it.
        ...(text.startsWith('\n') ? [start] : []),
        ...(text.endsWith('\n') ? [start + text.length] : []),
    ];
    const replaced = [...run.map(({ change }) => change), ...gone];
    const isSeam = (at: number) =>
        seams.some((seam) =>
            isSeparator(live.slice(Math.min(seam, at), Math.max(seam, at))),
        );
    const isTyped = (at: number, end: number) => {
        const part = live.slice(
            Math.max(at, start),
            Math.min(end, start + text.length),
        );
        return !isSeparator(part) || (part !== '' && isMark(was.text));
    };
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
            (each) =>
                !has(old, each.change) &&
                (at === end
                    ? each.start <= at && at <= each.end
                    : each.start < end && at < each.end),
        );
        if (!isApart || !isEdited) {
            continue;
        }
        const added = [...before, ...after];
        const hasMore = added.length > 0;
        let isBack: boolean;
        if (kind === 'undo') {
            // With code where it was, a deletion is not what is there.
            isBack = !hasMore || !isSeparator(was.text);
        } else if (text === '') {
            // What deleting left is where it was deleted from.
            isBack = (isTakenOut || hasMore) && at <= start && start <= end;
        } else {
            isBack = hasMore && !isTyped(at, end);
        }
        const isMixed =
            added.some((each) => each.from < each.to && !isCut(old, each)) &&
            added.some((each) => each.text !== '');
        // `was` can read as code that plays, such as what it became.
        const replacesMore = added.some((each) =>
            hasMoreThan(replaced, playing, each),
        );
        // The same code gone on one side of `was` and new on the other: it is on
        // the other side of that code.
        const isElsewhere =
            hasMore &&
            added.map((each) => each.text).join('') ===
                added.map((each) => playing.slice(each.from, each.to)).join('');
        if (!isBack || isMixed || isElsewhere || replacesMore) {
            continue;
        }
        const told = retell(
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
