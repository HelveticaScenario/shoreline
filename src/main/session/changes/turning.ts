import type { FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    growth,
    type Habits,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
    turn,
} from './changes';
import { hunksOf } from './hunks';
import { readPatch } from './patches';
import { isWord } from './placing';
import { settle } from './settle';
import { type Typed, withWords } from './typing';

/** A change, with where it is in the text everyone sees. */
interface Place {
    readonly change: Change;
    readonly k: number;
    readonly start: number;
    readonly end: number;
}

/** The state after a control that `author` moved wrote its value. */
export function turnIn(
    state: State,
    { author, end, start, text }: Typed,
    paramResolver: FacetParamResolver | undefined,
): State {
    const made = { end, start, text };
    const write = (next: State, each: TextEdit, place = placeOf(next, each)) =>
        turn(next, each, author, habitsOf(next, each, place), (plain) =>
            settle(plain, author, paramResolver),
        );
    if (!heldBeside(state, made).some((place) => isWithin(place, made))) {
        return write(state, made);
    }
    // Only what is new is written, so that nobody's code becomes another's.
    const live = textOf(state);
    const whole = { a: 0, b: text.length, from: start, to: end };
    return hunksOf(live, whole, text).reduceRight(
        (next, { a, b, from, to }) => {
            const each = { end: to, start: from, text: text.slice(a, b) };
            const place = placesBeside(next, each).find(
                (one) => isWithin(one, made) && !isWithin(one, each),
            );
            return write(next, each, place);
        },
        state,
    );
}

/** The changes that an edit is in or right beside. */
function placesBeside({ changes }: State, made: TextEdit): Place[] {
    let shift = 0;
    return changes
        .map((change, k) => {
            const start = change.from + shift;
            shift += growth([change]);
            return { change, end: start + change.text.length, k, start };
        })
        .filter(({ end, start }) => made.start <= end && start <= made.end);
}

const heldBeside = (state: State, made: TextEdit) =>
    placesBeside(state, made).filter(({ change }) => change.owner !== NOBODY);

/** Whether any of a change is in code that an edit replaces. */
const isWithin = ({ end, start }: Place, made: TextEdit) =>
    start < made.end && made.start < end;

/** Whether an edit and a change right beside it are parts of one word. */
function isOneWord(
    state: State,
    { end, start, text }: TextEdit,
    { change, ...place }: Place,
): boolean {
    const live = textOf(state);
    const isIn = (one: string | undefined, other: string | undefined) =>
        isWord(one) && isWord(other);
    if (place.start === place.end) {
        const was = state.playing.slice(change.from, change.to);
        return (
            (isIn(text[0], live[start - 1]) && isWord(was[0])) ||
            (isIn(text.at(-1), live[end]) && isWord(was.at(-1)))
        );
    }
    return place.end === start
        ? isIn(live[start - 1], text[0] ?? live[end])
        : isIn(live[end], text.at(-1) ?? live[start - 1]);
}

/**
 * The change right beside a control's edit that the edit is part of: one that
 * waits for it, one to the same word, or the statement that it adds code to if
 * that has never played.
 */
function placeOf(state: State, made: TextEdit): Place | undefined {
    const held = heldBeside(state, made);
    if (held.some((place) => isWithin(place, made))) {
        return undefined;
    }
    const word = held.find((place) => isOneWord(state, made, place));
    if (made.start < made.end) {
        return word;
    }
    const waiting = placesBeside(state, made).find(
        ({ change }) => change.owner === NOBODY,
    );
    if (waiting || word) {
        return waiting ?? word;
    }
    const played = readPatch(state.playing).tree.byId;
    const isNew = readPatch(textOf(state)).tree.slots.some(
        ({ id, sourceText, span: { start } }) =>
            !played.has(id) &&
            start < made.start &&
            made.start <= start + sourceText.trimEnd().length,
    );
    return isNew ? held.find(({ change }) => change.text !== '') : undefined;
}

/** Makes an edit in the change at `place`, if there is one, and what it is within. */
function habitsOf(state: State, made: TextEdit, place?: Place): Habits {
    return withWords(state, made, {
        ceiling: (at) => at,
        floor: (at) => at,
        joins: (change) => change === place?.change,
        // Code added to a statement comes after what was deleted from it there,
        // and before the statements that were deleted after it.
        precedes: (change) =>
            place
                ? state.changes.indexOf(change) > place.k
                : state.playing.slice(change.from, change.to).includes('\n'),
    });
}
