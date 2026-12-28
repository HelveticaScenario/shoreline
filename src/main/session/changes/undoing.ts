import { diffEdit, type FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    controlEdit,
    edit,
    has,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import type { Written } from './backlog';
import { habitsIn, only, placesBeside } from './placing';
import { givenBack } from './returning';
import type { Reversed } from './reversing';
import { give, isOpenTo, swap, withoutNone } from './telling';
import { isSameCode } from './patches';
import { type Place, placesOf } from './places';
import { settle } from './settle';
import { habitsOf, tidy } from './typing';
import { heldBy } from './untouched';

/**
 * The state after someone undid or redid an edit. Every change that they took
 * and now put back is its holder's again.
 */
export function undoIn(
    state: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
    reversed?: Reversed,
): State {
    const { author } = made;
    const run = ownBeside(state, made, author);
    const habits = run ? habitsIn(state, made, run) : habitsOf(state, made);
    const giveBack = (now: State) => {
        const { start, text } = made;
        // Either side of code that someone deleted is where it was.
        const ways = placesBeside(now, {
            end: start + text.length,
            start,
            text,
        }).flatMap(({ k }) => [swap(now, k - 1), swap(now, k)]);
        for (const way of [now, ...ways]) {
            const back = givenBack(state, way, made);
            if (back !== way) {
                return back;
            }
        }
        return now;
    };
    const undone = edit(state, made, author, habits, (plain) =>
        withoutNone(
            giveBack(tidy(giveBack(plain), made, paramResolver)),
            isOpenTo(state, made),
        ),
    );
    return (
        leftIn(state, undone, made, paramResolver, reversed) ??
        undone.changes
            .filter(
                (each) => each.owner === author && !has(state.changes, each),
            )
            .reduce(
                (now, each) => stillTheirs(state, laidOutBack(now, each), each),
                undone,
            )
    );
}

/**
 * `now` with `change`, a deletion that an undo in `before` left, whoever's it was
 * before that if all the code it takes away is code that they alone deleted.
 */
function stillTheirs(before: State, now: State, change: Change): State {
    const { from, owner, to } = change;
    const k = now.changes.indexOf(change);
    const was = before.changes.filter(
        (each) =>
            each.text === '' &&
            each.from < to &&
            from < each.to &&
            /\S/.test(
                before.playing.slice(
                    Math.max(from, each.from),
                    Math.min(to, each.to),
                ),
            ),
    );
    return change.text === '' &&
        k !== -1 &&
        was.length === 1 &&
        ![owner, NOBODY].includes(was[0].owner)
        ? heldBy(now, k, was[0].owner)
        : now;
}

/**
 * What undoing in an edit that someone else has touched since leaves: it is
 * still theirs. Null where they hold it anyway, as `undone` has it, or where all
 * that they wrote is undone or replaced, or where they had it only by the edit
 * that is undone. Redoing is making the edit again.
 */
function leftIn(
    state: State,
    undone: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
    reversed: Reversed | undefined,
): State | null {
    const { author, end, kind, start } = made;
    const isIn = (place: Place) =>
        start === end
            ? place.start < start && start < place.end
            : place.start <= start &&
              end <= place.end &&
              end - start < place.end - place.start;
    const places = placesOf(state.changes);
    // What they undo can be their own beside it, or that they deleted there.
    const isOwn = state.changes.some(
        (each) => each.owner === author && !has(undone.changes, each),
    );
    const holder = places.find(isIn)?.change;
    const isAuthors = undone.changes.some(
        (each) => each.owner === author && !has(state.changes, each),
    );
    if (
        kind !== 'undo' ||
        !holder ||
        isOwn ||
        [author, NOBODY].includes(holder.owner) ||
        !isAuthors ||
        (reversed?.wasOwn && reversed.leftTo === holder.owner)
    ) {
        return null;
    }
    const left = controlEdit(
        state,
        made,
        author,
        only(holder),
        (plain) => plain,
    );
    return settle(left, holder.owner, paramResolver);
}

const wordsOf = (text: string) => (text.match(/\w+/g) ?? []).join(' ');

/**
 * `state` with `change` its holder's again if it is code that was taken, laid
 * out anew since: put back as it was, and then laid out as it is.
 */
function laidOutBack(state: State, change: Change): State {
    const live = textOf(state);
    const { author, end, k, start } = {
        ...placesOf(state.changes).find((each) => each.change === change)!,
        author: change.owner,
    };
    const writing = (text: string) =>
        live.slice(0, start) + text + live.slice(end);
    const was = state.taken.findLast(
        ({ from, owner, text, to }) =>
            owner !== author &&
            from === change.from &&
            to === change.to &&
            /\w/.test(text) &&
            wordsOf(text) === wordsOf(change.text) &&
            isSameCode(live, writing(text)),
    );
    if (!was) {
        return state;
    }
    const back = edit(
        state,
        { end, start, text: was.text },
        author,
        only(change),
        (plain) => give(plain, k, was.owner),
    );
    const laidOut = { end: start + was.text.length, start, text: change.text };
    return controlEdit(
        back,
        laidOut,
        author,
        only(back.changes[k]),
        (plain) => plain,
    );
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
