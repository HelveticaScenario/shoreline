import { applyEdit } from '@shoreline/lang';
import { without, type Written } from './backlog';
import { type Habits, type State, textOf, type } from './changes';

/** An edit, and the state that it was made to. */
export interface Step {
    readonly before: State;
    readonly written: Written;
}

const asIs: Habits = {
    ceiling: (at) => at,
    floor: (at) => at,
    joins: () => false,
    precedes: () => false,
};

/**
 * The state after `made` undid or redid what its author did in the last of
 * `steps`, as others' edits alone leave it from before that: everyone holds what
 * they would without it. Null if it leaves any other text than that, or others
 * wrote beside what it takes back.
 */
export function unwritten(
    state: State,
    made: Written,
    steps: readonly Step[],
    replay: (base: State, edits: readonly Written[]) => State,
): State | null {
    const { author } = made;
    const live = applyEdit(textOf(state), made);
    let others: Written[] = [];
    for (const { before, written } of steps.toReversed()) {
        if (written.author !== author) {
            others = [written, ...others];
            continue;
        }
        const left = without(written, others);
        if (!left) {
            return null;
        }
        others = left;
        if (others.reduce(applyEdit, textOf(before)) === live) {
            const was = replay(before, others);
            const back = type(state, made, author, asIs, () => was);
            return back.changes === was.changes ? back : null;
        }
    }
    return null;
}
