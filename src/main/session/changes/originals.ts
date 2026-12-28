import { diffEdit, type SourceSpan } from '@shoreline/lang';
import type { Written } from './backlog';
import { type Change, edit, has, type State, textOf } from './changes';
import { type Place, placesOf } from './places';
import { only } from './placing';
import { heldBy } from './untouched';

/**
 * What each performer had of code before someone else changed it is remembered,
 * and is theirs again once that is undone. What anyone undoes in such code was in
 * what the others had of it too.
 */

/**
 * `next`, which undoing `made` in `state` left, with what others had of the code
 * that someone holds remembered as it is without what was undone.
 */
export function withOriginals(state: State, next: State, made: Written): State {
    const were = made.reversed?.before;
    const places = placesOf(state.changes);
    // What someone had before the edit that is undone never had that in it.
    const isBefore = (was: Change) =>
        !were ||
        were.taken.some(
            ({ owner, text }) => owner === was.owner && text === was.text,
        );
    return next.changes.reduce((now, change, k) => {
        if (has(state.changes, change)) {
            return withThose(now, k, originalsOf(state, change));
        }
        const holder = places.find(
            (place) =>
                place.change.owner === change.owner &&
                (place.change.text === change.text ||
                    (isAt(place.change, change) && isIn(made, place))),
        );
        return withThose(
            now,
            k,
            holder
                ? originalsOf(state, holder.change).map((was) =>
                      isBefore(was) || change.text === holder.change.text
                          ? was
                          : without(was, holder, made),
                  )
                : were && has(were.changes, change)
                  ? originalsOf(were, change)
                  : [],
        );
    }, next);
}

const isAt = (one: Change, other: Change) =>
    one.from === other.from && one.to === other.to;

const isIn = ({ end, start }: SourceSpan, place: Place) =>
    place.start <= start && end <= place.end;

/** What others had of what `holder` holds, the earliest first. */
const originalsOf = ({ taken }: State, holder: Change): readonly Change[] =>
    taken.filter((was) => isAt(was, holder) && /\w/.test(was.text));

/** `was`, which someone took, with what `made` undoes in that undone in it too. */
function without(was: Change, holder: Place, made: Written): Change {
    const since = diffEdit(was.text, holder.change.text);
    if (!since || !isIn(made, holder)) {
        return was;
    }
    const by = since.text.length - (since.end - since.start);
    const [start, end] = [made.start, made.end].map((at) => at - holder.start);
    const isAfter = since.start + since.text.length <= start;
    if (!isAfter && since.start < end) {
        return was;
    }
    const shift = isAfter ? by : 0;
    return {
        ...was,
        text:
            was.text.slice(0, start - shift) +
            made.text +
            was.text.slice(end - shift),
    };
}

/**
 * `state` as if change `k` had been written as each of `were` in turn, by whoever
 * did, and then as it is.
 */
function withThose(state: State, k: number, were: readonly Change[]): State {
    const last = state.changes[k];
    const those = were.map(({ owner, text }) => ({ ...last, owner, text }));
    if (those.every((was) => has(state.taken, was))) {
        return state;
    }
    const told = [...those, last].reduce(
        (now, { owner, text }) => {
            const { change, end, start } = placesOf(now.changes)[k];
            const made = { end, start, text };
            return edit(now, made, owner, only(change), (plain) => plain);
        },
        heldBy(state, k, those[0].owner),
    );
    const isSame =
        told.changes.length === state.changes.length &&
        told.changes.every((change) => has(state.changes, change)) &&
        told.playing === state.playing &&
        textOf(told) === textOf(state);
    return isSame ? told : state;
}
