import { diffEdits } from '@shoreline/lang';
import { canGoOn, isTakenBack, type Made, onlyNew } from './backlog';
import {
    type Change,
    edit,
    type Habits,
    has,
    NOBODY,
    rediffTaken,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { atItems, follow, keyOf } from './following';
import type { Replayed } from './goingBack';
import type { Followed, Tracked } from './items';
import { mend } from './marks';
import { readPatch } from './patches';
import { meets, placesOf } from './places';
import { waysOf } from './recalling';

/** How much code everyone but `author` holds changes of. */
export const heldBeside = (
    { changes, playing }: State,
    author: string,
): number =>
    changes
        .filter(({ owner }) => owner !== author)
        .map(({ from, text, to }) => playing.slice(from, to) + text)
        .join('')
        .replace(/[\s,]/g, '').length;

/**
 * Whether an edit that leaves the text unreadable leaves more of what its author
 * had finished before on its own in `alone` than in `one`, and everyone else
 * holds what they did.
 */
function keepsMore(
    { changes: before, playing }: State,
    alone: State,
    one: State,
    { author }: Made,
): boolean {
    const isOwn = ({ owner }: Change) => owner === author;
    // What is deleted beside new code is what that is in place of.
    const isReplaced = ({ from, text, to }: Change) =>
        text === '' &&
        alone.changes.some(
            (each) =>
                isOwn(each) &&
                each.from === each.to &&
                (each.from === from || each.to === to),
        );
    const isFinished = (change: Change) =>
        isOwn(change) &&
        !isReplaced(change) &&
        has(before, change) &&
        /[^\s,]/.test(change.text + playing.slice(change.from, change.to)) &&
        !waysOf(playing, change).some((way) => has(one.changes, way)) &&
        readPatch(mend(alone, new Set([change])).source).broken.length === 0;
    return (
        alone.changes.some(isFinished) &&
        alone.changes.every((change) => isOwn(change) || has(before, change)) &&
        readPatch(textOf(one)).broken.length > 0
    );
}

/**
 * Whether all that a step wrote is someone else's, such as an entry of theirs
 * that it put in another place.
 */
export function isOthers({ state, steps }: Replayed, k: number): boolean {
    const { author, start, text } = steps[k].made;
    const { changes } = steps.at(k + 1)?.before ?? state;
    const place = { end: start + text.length, start };
    const written = placesOf(changes).filter((each) => meets(place, each));
    return (
        /\w/.test(text) &&
        written.length > 0 &&
        written.every(({ change }) => change.owner !== author)
    );
}

/** An edit made by itself, told as something else. */
const APART: Habits = {
    ceiling: (at) => at,
    floor: (at) => at,
    joins: () => false,
    precedes: () => true,
};

/**
 * `state` with `made` in it, told as in `told`, by the steps that any edit is.
 * Null where someone else would lose or gain an edit by it.
 */
export function toldIn(state: State, made: Made, told: State): State | null {
    const { author } = made;
    const back = told.changes.filter(
        (change) =>
            change.owner !== author &&
            !has(state.changes, change) &&
            !has(state.taken, change),
    );
    const before = rediffTaken(state, [...state.taken, ...back]);
    const next = edit(before, made, author, APART, () => told);
    return next.changes === told.changes ? rediffTaken(next, told.taken) : null;
}

/** What an edit to a state writes and takes out. */
export const editIn = (state: State, made: Made): TextEdit =>
    atItems(textOf(state), canGoOn(made) ? onlyNew(made) : made);

/**
 * What `made` left of `state`, with where each item is that it takes away. One
 * that plays only until its author goes on writing is followed from before they
 * began to.
 */
export function followedTo(
    state: Tracked,
    { state: next, steps }: Replayed,
    made: Made,
): Tracked {
    // Neither a control nor a format takes away what moved.
    const by = canGoOn(made) ? made.author : NOBODY;
    const edits =
        made.kind === 'format'
            ? diffEdits(textOf(state), textOf(next))
            : [editIn(state, made)];
    const left = follow(state, edits, by, next);
    const last = steps.at(-1);
    const known = new Set(state.followed.map(keyOf));
    const back = new Set(
        last?.followed?.map(keyOf).filter((key) => !known.has(key)),
    );
    if (!last?.followed || back.size === 0) {
        return left;
    }
    const { before, followed } = last;
    const whole = follow(
        { ...before, followed },
        [editIn(before, last.made)],
        by,
        next,
    );
    const isBack = (each: Followed) => back.has(keyOf(each));
    return {
        ...left,
        followed: [
            ...left.followed.filter((each) => !isBack(each)),
            ...whole.followed.filter(isBack),
        ],
    };
}

/** The changes whose code is all in what an edit replaces. */
export const addedIn = ({ changes }: State, made: Made): readonly Change[] =>
    placesOf(changes)
        .filter(
            ({ change, end, start }) =>
                change.text.trim() !== '' &&
                made.start <= start &&
                end <= made.end,
        )
        .map(({ change }) => change);

/** What an edit leaves as part of one that its author made before. */
export interface GoneOn extends Replayed {
    /** What the edits since leave without that one, but for what it deletes. */
    readonly without: () => Replayed;
    /** Whether it deletes any code, or the last edit of it did. */
    readonly isDeletion: boolean;
}

/**
 * What an edit leaves: `one`, as part of an edit before it, or what it leaves
 * `alone`.
 */
export function leftBy(
    now: Replayed,
    made: Made,
    one: GoneOn,
    alone: () => Replayed,
): Replayed {
    const { author } = made;
    const own = ({ state: { changes } }: Replayed) =>
        changes.filter(({ owner }) => owner === author).length;
    const held = (each: Replayed) => heldBeside(each.state, author);
    // One that leaves its author no fewer changes than they had goes on, unless
    // it puts what they took from someone in another place.
    const isOn = !one.isDeletion && own(one) >= own(now);
    const last = now.steps.at(-1)?.made;
    const isElsewhere =
        !isTakenBack(made) &&
        last !== undefined &&
        (made.end < last.start || last.start + last.text.length < made.start);
    if (isOn && !isElsewhere) {
        return one;
    }
    const other = alone();
    if (isOn) {
        return held(other) > held(one) ? other : one;
    }
    if (
        held(one) === held(other) &&
        keepsMore(now.state, other.state, one.state, made)
    ) {
        return other;
    }
    // It is one of the two that leaves the others what they hold without it: code
    // deleted on both sides of what someone else deleted is two deletions, and
    // none of theirs.
    const theirs = one.isDeletion ? held(one.without()) : 0;
    const isOff = (each: Replayed) => Math.abs(theirs - held(each));
    return !one.isDeletion || isOff(one) <= isOff(other) ? one : other;
}
