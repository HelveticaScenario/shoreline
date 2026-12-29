import { type FacetParamResolver, hunksOf, pairSlots } from '@shoreline/lang';
import {
    controlEdit,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import type { Written } from './backlog';
import { isSameCode, readPatch } from './patches';
import { type Place, placesOf } from './places';
import { habitsIn, placesBeside } from './placing';
import { isWord } from './telling';
import { settle } from './settle';

/** The state after `made` is written. In code that nobody holds, it is `author`'s. */
export function controlEditIn(
    state: State,
    { author, end, start, text }: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    const made = { end, start, text };
    const write = (next: State, each: TextEdit, place = placeOf(next, each)) =>
        controlEdit(
            next,
            each,
            author,
            habitsIn(next, each, place ? [place.change] : []),
            (plain) => settle(plain, author, paramResolver),
        );
    const held = heldBeside(state, made).filter((place) =>
        isWithin(place, made),
    );
    if (held.every((place) => place.start <= start && end <= place.end)) {
        return write(state, made);
    }
    // Only what is new is written, so that nobody's code becomes another's.
    const live = textOf(state);
    const whole = { a: 0, b: text.length, from: start, to: end };
    return hunksOf(live, whole, text).reduceRight(
        (next, { a, b, from, to }) => {
            const each = { end: to, start: from, text: text.slice(a, b) };
            // Beside a change of someone else's, only layout goes in it.
            const place = placesBeside(next, each).find(
                (one) =>
                    isWithin(one, made) &&
                    (one.change.owner === author || !/\w/.test(each.text)),
            );
            return write(next, each, place);
        },
        state,
    );
}

/** Whether an edit only lays out code that someone else holds and that never played. */
export function isLayoutIn(state: State, made: Written): boolean {
    const { author, end, kind, start, text } = made;
    const live = textOf(state);
    return (
        kind === 'typing' &&
        (text + live.slice(start, end)).trim() === '' &&
        placesOf(state.changes).some(
            ({ change, ...place }) =>
                change.owner !== author &&
                change.owner !== NOBODY &&
                place.start < start &&
                end < place.end,
        ) &&
        isSameCode(live, live.slice(0, start) + text + live.slice(end))
    );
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
    const { slots } = readPatch(textOf(state)).tree;
    const pairs = pairSlots(readPatch(state.playing).tree.slots, slots);
    const isNew = slots.some(
        (slot) =>
            !pairs.has(slot) &&
            slot.span.start < made.start &&
            made.start <= slot.span.start + slot.sourceText.trimEnd().length,
    );
    return isNew ? held.find(({ change }) => change.text !== '') : undefined;
}
