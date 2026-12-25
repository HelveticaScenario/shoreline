import { diffEdit, type FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    growth,
    type State,
    type TextEdit,
    type,
} from './changes';
import { habitsIn, placesBeside } from './placing';
import { give, retell } from './telling';
import { habitsOf, tidy, type Written } from './typing';

/**
 * The state after someone undid or redid an edit. Every change that they took
 * and now put back is its holder's again.
 */
export function undoIn(
    state: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    const { author } = made;
    const run = ownBeside(state, made, author);
    const habits = run ? habitsIn(state, made, run) : habitsOf(state, made);
    const giveBack = (now: State) => givenBack(state, now, author);
    return type(state, made, author, habits, (plain) =>
        giveBack(tidy(giveBack(plain), made, paramResolver)),
    );
}

/** `now` with every change that `author` took, and that what they wrote makes again, given back. */
function givenBack(before: State, now: State, author: string): State {
    const isNew = (change: Change) => !before.changes.includes(change);
    return before.taken
        .toReversed()
        .reduce((next, was) => madeAgain(next, was, author, isNew), now);
}

/**
 * `state` with changes of `author`'s in a row that together do what `was` did
 * told as it, and given to who held it. At least one of them is new.
 */
function madeAgain(
    state: State,
    was: Change,
    author: string,
    isNew: (change: Change) => boolean,
): State {
    const { changes } = state;
    const size = growth([was]);
    for (let i = 0; i < changes.length; i++) {
        let grown = 0;
        let hasNew = false;
        for (let j = i; changes[j]?.owner === author; j++) {
            grown += growth([changes[j]]);
            hasNew ||= isNew(changes[j]);
            if (!hasNew || grown !== size) {
                continue;
            }
            const told = retell(
                state,
                [i, j + 1],
                [
                    Math.min(changes[i].from, was.from),
                    Math.max(changes[j].to, was.to),
                ],
                [{ ...was, owner: author }],
            );
            if (told !== state) {
                return give(told, i, was.owner);
            }
        }
    }
    return state;
}

/**
 * The changes in a row of `author`'s that code they put back goes in: of those
 * right beside it, the ones that replace the most of it.
 */
function ownBeside(
    state: State,
    made: TextEdit,
    author: string,
): readonly Change[] | null {
    if (made.start < made.end) {
        return null;
    }
    const runs: Change[][] = [];
    let last = -1;
    for (const { change, k } of placesBeside(state, made)) {
        if (change.owner === author) {
            if (k === last + 1 && runs.length > 0) {
                runs.at(-1)!.push(change);
            } else {
                runs.push([change]);
            }
            last = k;
        }
    }
    const putBack = (run: readonly Change[]) => {
        const was = state.playing.slice(run[0].from, run.at(-1)!.to);
        const { end, start } = diffEdit(was, made.text) ?? { end: 0, start: 0 };
        return was.length - (end - start);
    };
    return runs.toSorted((a, b) => putBack(b) - putBack(a)).at(0) ?? null;
}
