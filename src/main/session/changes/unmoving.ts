import type { SourceSpan } from '@shoreline/lang';
import {
    type Change,
    rediff,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { hasCode, isOption, leastOf } from './finding';
import { type Moved, movedIn } from './halves';
import type { Tracked } from './items';
import { codeStart, placesOf } from './places';

/** What stretches of what plays are to read as, without who has it so. */
type Told = readonly Omit<Change, 'owner'>[];

/**
 * `state` for an edit that deletes what someone moved or renamed. With no other
 * code, or as it only begins to from the end, what they moved is told as the
 * code that it went past put on its other side, and what they renamed as changed
 * where it plays: the edit is then of the code that plays, and of nothing else
 * that moved. With all that it went past, it is told as one change to all of that.
 */
export function unmoved(state: Tracked, made: TextEdit, author: string): State {
    if (made.text !== '') {
        return state;
    }
    const text = textOf(state);
    const isRest = (one: number, other: number) =>
        !hasCode(text.slice(one, other));
    // An option that moved is one edit, which whoever deletes it takes whole.
    const moved = movedIn(state).filter(({ gone }) => !isOption(gone.item));
    const gone = moved.filter(
        ({ at }) => made.start <= codeStart(text, at) && at.end <= made.end,
    );
    const begun =
        gone.length === 0 &&
        moved.find(({ at }) => at.end <= made.end && isRest(at.end, made.end));
    const isWith = (one: Moved, other: Moved) =>
        one.gone.change === other.gone.change &&
        one.made.change === other.made.change;
    const all = (
        begun ? moved.filter((each) => isWith(each, begun)) : gone
    ).toSorted((one, other) => one.at.start - other.at.start);
    const [first, last] = [all.at(0), all.at(-1)];
    if (!first || !last || first.made.change.owner === author) {
        return state;
    }
    const { changes, playing } = state;
    const halves = all.flatMap(
        ({ gone: { change }, made: { change: now } }) => [
            changes.indexOf(change),
            changes.indexOf(now),
        ],
    );
    const [i, j] = [Math.min(...halves), Math.max(...halves)];
    const places = placesOf(changes);
    const [from, to] = [changes[i].from, changes[j].to];
    const [start, end] = [places[i].start, places[j].end];
    let told: Told = [];
    if (
        all.every((each) => isWith(each, first)) &&
        isRest(made.start, first.at.start) &&
        isRest(last.at.end, made.end)
    ) {
        told = inPlace(text, first, last, { end, from, start, to });
    } else if (isRest(start, made.start) && isRest(made.end, end)) {
        told = [{ from, text: text.slice(start, end), to }];
    }
    const { owner } = changes[i];
    return rediff(
        state,
        [i, j + 1],
        [from, to],
        told
            .flatMap((each) => leastOf(playing, each))
            .map((each) => ({ ...each, owner })),
    );
}

/** What moved together, from `first` to `last`, where it plays. */
function inPlace(
    text: string,
    first: Moved,
    last: Moved,
    { end, from, start, to }: Omit<Change, 'owner' | 'text'> & SourceSpan,
): Told {
    const { start: one } = first.gone.item;
    const { end: other } = last.gone.item;
    return [
        { from, text: text.slice(start, first.at.start), to: one },
        { from: one, text: text.slice(first.at.start, last.at.end), to: other },
        { from: other, text: text.slice(last.at.end, end), to },
    ];
}
