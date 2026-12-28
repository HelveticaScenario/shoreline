import { applyEdits } from '@shoreline/lang';
import type { Made } from './backlog';
import { growth, has, type State, textOf } from './changes';
import { toldIn } from './goingOn';
import type { Tracked } from './items';

/** An edit, and the state that it was made to. */
export interface Step {
    readonly before: State;
    /** What was followed in that, unless it is one that nobody saw. */
    readonly followed?: Tracked['followed'];
    readonly made: Made;
}

/** A state, and the latest edits that led to it since what plays changed. */
export interface Replayed {
    readonly followed?: Tracked['followed'];
    readonly state: State;
    readonly steps: readonly Step[];
}

/** A state with what is followed in it, and those edits. */
interface Reached extends Replayed {
    readonly state: Tracked;
}

/** What `author`, who is the only one to have edited since, made an edit to. */
interface Past extends Reached {
    readonly author: string;
    /** Whether they have moved an option since, so that others' are told anew. */
    readonly isMoved: boolean;
}

/** A state, and what each of the last edits in a row of one performer's was made to. */
export interface Now extends Reached {
    readonly past: readonly Past[];
}

/** How many edits back a performer can go on with one. */
export const STEPS = 500;

/**
 * Everyone holds what they did at one of `past` where `made` puts the text back
 * as it was then, as only its author has edited since. Where they moved options,
 * what plays has those in the order that they were in too.
 */
export function goneBack(
    state: State,
    made: Made,
    past: readonly Past[],
): Reached | null {
    const { text } = applyEdits(textOf(state), [made]);
    const k = past.findLastIndex(
        (each) =>
            each.state.playing.length + growth(each.state.changes) ===
                text.length && textOf(each.state) === text,
    );
    if (k < 0) {
        return null;
    }
    const { isMoved, state: was, steps } = past[k];
    const told = isMoved ? was : toldIn(state, made, was);
    return told && { state: { ...told, followed: was.followed }, steps };
}

/**
 * Whether an edit by `author` left what plays, or something that others hold, in
 * another place, which only moving options or laying the patch out does.
 */
const movesOthers = (before: State, after: State, author: string): boolean =>
    after.playing !== before.playing ||
    after.changes.some(
        (change) =>
            change.owner !== author &&
            !has(before.changes, change) &&
            !has(before.taken, change),
    );

/**
 * `past` with `now`, to which `author` made the edit that left `next`. Others'
 * edits can have been told anew for it.
 */
export function pastWith(
    past: readonly Past[],
    { state, steps }: Reached,
    next: Replayed,
    author: string,
    isTold: boolean,
): readonly Past[] {
    const isMoved = isTold || movesOthers(state, next.state, author);
    const all = [...past, { author, isMoved, state, steps }].slice(-STEPS);
    return isMoved ? all.map((each) => ({ ...each, isMoved })) : all;
}
