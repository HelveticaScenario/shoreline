import { diffEdits, growth, type SourceSpan } from '@shoreline/lang';
import type { Written } from './backlog';
import {
    type Change,
    commit,
    has,
    rebase,
    type State,
    textOf,
} from './changes';
import { type Place, placesOf } from './places';

/** Whether a change is in a stretch of the text, and not only at an end of it. */
const isWithin = ({ end, start }: SourceSpan, place: Place): boolean =>
    start <= place.start &&
    place.end <= end &&
    (place.start < place.end || (start < place.start && place.start < end));

/** Whether a stretch of the text has any of a change in it. */
const overlaps = ({ end, start }: SourceSpan, place: Place): boolean =>
    place.start < place.end
        ? place.start < end && start < place.end
        : start < place.start && place.start < end;

/** Where a stretch of the text that starts and ends in no change plays. */
function playedAt(
    places: readonly Place[],
    { end, start }: SourceSpan,
): Pick<Change, 'from' | 'to'> {
    const before = (at: number, isPast: (place: Place) => boolean) => {
        const last = places.findLast(isPast);
        return last ? at - last.end + last.change.to : at;
    };
    return {
        from: before(start, (place) => place.end <= start),
        to: before(end, (place) => place.start < end),
    };
}

/**
 * `state`, which someone's undo left, with all that it puts back held as it was
 * right before they took it out. Left as it is where only they and what plays had
 * any of that, where they took out only part of an edit, and where other code
 * plays there since.
 */
export function restored(state: State, made: Written): State {
    const { author, reversed, start, text } = made;
    if (!reversed || text === '') {
        return state;
    }
    const { before } = reversed;
    const was = { end: reversed.start + text.length, start: reversed.start };
    const places = placesOf(before.changes);
    const held = places.filter((place) => isWithin(was, place));
    if (
        textOf(before).slice(was.start, was.end) !== text ||
        held.every(({ change }) => change.owner === author) ||
        places.some((place) => overlaps(was, place) && !held.includes(place))
    ) {
        return state;
    }
    const played = playedAt(places, was);
    const edits = diffEdits(before.playing, state.playing);
    if (
        edits.some((each) => each.start < played.to && played.from < each.end)
    ) {
        return state;
    }
    const by = edits
        .filter((each) => each.end <= played.from)
        .reduce((sum, each) => sum + growth(each), 0);
    const plays = { from: played.from + by, to: played.to + by };
    const back = { end: start + text.length, start };
    // The undo can be told as code put beside what is still taken out.
    const isTold = (place: Place) =>
        overlaps(back, place) ||
        (place.change.owner === author &&
            place.change.text === '' &&
            place.change.from < plays.to &&
            plays.from < place.change.to);
    const now = placesOf(state.changes);
    const told = now.filter(isTold).map(({ change }) => change);
    const rest = now.filter((place) => !isTold(place));
    if (told.every((change) => has(before.changes, change))) {
        return state;
    }
    // As if all of it played, and then as it was, from the end.
    const landed = commit(state, (change) => told.includes(change));
    const at = playedAt(placesOf(landed.changes), back).from;
    const next = held.reduceRight((left, { change, start: first }, i) => {
        const from = at + first - was.start;
        // What it took out goes before what was added there after that.
        const later = held.slice(i + 1).map((each) => each.change);
        return rebase(
            left,
            [from, from + change.text.length],
            before.playing.slice(change.from, change.to),
            change.owner,
            ({ owner, text: code }) =>
                later.some(
                    (each) => each.owner === owner && each.text === code,
                ),
        );
    }, landed);
    const isSame =
        next.playing === state.playing &&
        textOf(next) === textOf(state) &&
        next.changes.length === rest.length + held.length;
    return isSame
        ? {
              ...next,
              taken: state.taken.filter((each) => !has(next.changes, each)),
          }
        : state;
}
