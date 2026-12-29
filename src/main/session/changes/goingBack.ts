import { applyEdits } from '@shoreline/lang';
import type { Made } from './backlog';
import { growth, has, NOBODY, type State, textOf } from './changes';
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
    /** Whether what others hold has been told anew since. */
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
 * as it was then, as only its author has edited since.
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
 * another place, as laying the patch out does.
 */
const movesOthers = (before: State, after: State, author: string): boolean =>
    after.playing !== before.playing ||
    after.changes.some(
        (change) =>
            change.owner !== author &&
            !has(before.changes, change) &&
            !has(before.taken, change),
    );

/** Whether a control's value plays and is not written in the text yet. */
const isWaiting = ({ changes }: State): boolean =>
    changes.some(({ owner }) => owner === NOBODY);

/**
 * `past` with `now`, to which `made` was made and left `next`. Others' edits can
 * have been told anew for it. Once a control writes the value that it plays, the
 * text without it is no text to go back to: nobody held that it differed.
 */
export function pastWith(
    past: readonly Past[],
    { state, steps }: Reached,
    next: Replayed,
    { author, kind }: Made,
    isTold: boolean,
): readonly Past[] {
    const isMoved = isTold || movesOthers(state, next.state, author);
    const all = [...past, { author, isMoved, state, steps }]
        .filter((each) => kind !== 'control' || !isWaiting(each.state))
        .slice(-STEPS);
    return isMoved ? all.map((each) => ({ ...each, isMoved })) : all;
}
