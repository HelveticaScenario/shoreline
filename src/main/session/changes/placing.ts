import { pairSlots, type PatchSlotNode } from '@shoreline/lang';
import {
    around,
    type Change,
    growth,
    type Habits,
    type State,
    type TextEdit,
    textOf,
    updateOf,
} from './changes';
import type { Written } from './backlog';
import { type Patch, readPatch } from './patches';
import { type Place, placesOf } from './places';
import { give, swap } from './telling';

export const isWord = (char: string | undefined) =>
    char !== undefined && /[\w$]/.test(char);

/** The changes that an edit is in or right beside. */
export const placesBeside = ({ changes }: State, made: TextEdit): Place[] =>
    placesOf(changes).filter(
        ({ end, start }) => made.start <= end && start <= made.end,
    );

/** Makes an edit in `run`, changes in a row, if it has any, and what it is within. */
export function habitsIn(
    state: State,
    made: TextEdit,
    run: readonly Change[],
): Habits {
    const last = run.at(-1);
    return withWords(state, made, {
        ceiling: (at) => at,
        floor: (at) => at,
        joins: (change) => run.includes(change),
        // Code added to a statement comes after what was deleted from it there,
        // and before the statements that were deleted after it.
        precedes: (change) =>
            last
                ? state.changes.indexOf(change) > state.changes.indexOf(last)
                : state.playing.slice(change.from, change.to).includes('\n'),
    });
}

/** `nearby`, with a word that the edit is made in changed whole. */
export function withWords(
    state: State,
    { end, start, text }: TextEdit,
    nearby: Habits,
): Habits {
    const { playing } = state;
    const live = textOf(state);
    const before = live[start - 1];
    const after = live[end];
    const { a, b, from, to } = around(state, { end, start, text }, nearby);
    const isFromInside =
        a === start &&
        isWord(before) &&
        (isWord(text[0] ?? after) || isWord(playing[from]));
    const isToInside =
        b === end &&
        isWord(after) &&
        (isWord(text.at(-1) ?? before) || isWord(playing[to - 1]));
    return {
        ...nearby,
        ceiling: (at) => {
            let last = at;
            if (isToInside) {
                while (isWord(playing[last])) {
                    last++;
                }
            }
            return last;
        },
        floor: (at) => {
            let first = at;
            if (isFromInside) {
                while (isWord(playing[first - 1])) {
                    first--;
                }
            }
            return first;
        },
    };
}

/**
 * Settles where the code goes that an edit left right beside a change of
 * someone else's. It can go before or after what they deleted, or be part of
 * what they wrote if the edit adds to that, and the text everyone sees is the
 * same. It goes where the author's own update reads as that text does.
 */
export function placeBeside(
    state: State,
    { author, start: at, text }: Written,
): State {
    let next = state;
    for (const isBefore of [true, false]) {
        const own = changeAt(next, author, at);
        const k = isBefore ? own - 1 : own;
        const theirs = isBefore ? k : k + 1;
        const [one, other] = [next.changes[k], next.changes[k + 1]];
        if (
            own !== -1 &&
            one &&
            other &&
            one.to === other.from &&
            next.changes[theirs].owner !== author
        ) {
            const taking = give(next, theirs, author);
            const back = state.playing.slice(one.from, other.to);
            const beyond = next.changes[isBefore ? k - 1 : k + 2];
            // Blank space alone does not put back part of a longer deletion.
            const isPart =
                back.trim() === '' &&
                beyond?.owner === next.changes[theirs].owner &&
                (isBefore ? beyond.to === one.from : beyond.from === other.to);
            const isPutBack = one.text + other.text === back && !isPart;
            next = isPutBack
                ? taking
                : ([next, swap(next, k), text === '' ? next : taking].find(
                      (each) => isClear(each, k, author),
                  ) ?? next);
        }
    }
    return next;
}

/** The change by `author` with code at `at` in the text everyone sees. */
const changeAt = ({ changes }: State, author: string, at: number): number =>
    placesOf(changes).findIndex(
        ({ change, end, start }) =>
            change.owner === author &&
            change.text !== '' &&
            start <= at &&
            at <= end,
    );

/** Whether the author's update reads as the text does, at `k` and beside it. */
function isClear(state: State, k: number, author: string): boolean {
    const isOwn = ({ owner }: Change) => owner === author;
    const own = readPatch(updateOf(state, isOwn));
    if (own.broken.length > 0 || isOneWord(state, k)) {
        return false;
    }
    const live = readPatch(textOf(state));
    const played = readPatch(state.playing).tree.slots;
    const inOwn = pairSlots(played, own.tree.slots);
    const inLive = pairSlots(played, live.tree.slots);
    const isLost = played.some((slot) => !inOwn.has(slot) && inLive.has(slot));
    const pairs = pairSlots(own.tree.slots, live.tree.slots);
    return (
        !isLost &&
        [k, k + 1].every((i) => {
            const change = state.changes.at(i);
            if (change && isOwn(change) && /^\s+$/.test(change.text)) {
                return !isInside(own, state, i, isOwn);
            }
            if (!change || !isOwn(change)) {
                return true;
            }
            const mine = statementAt(own, state, i, isOwn);
            const shared = statementAt(live, state, i, () => true);
            return mine && shared
                ? pairs.get(mine) === shared
                : mine === shared;
        })
    );
}

/** Whether an addition reads as one word with playing code deleted beside it. */
function isOneWord({ changes, playing }: State, k: number): boolean {
    const [one, other] = [changes[k], changes[k + 1]];
    if (one.owner === other?.owner) {
        return false;
    }
    return one.text === ''
        ? isWord(playing[one.to - 1]) && isWord(other.text[0])
        : other.text === '' &&
              isWord(one.text.at(-1)) &&
              isWord(playing[other.from]);
}

/** Whether change `k` is in the middle of a statement, with `picked` made. */
function isInside(
    { tree }: Patch,
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
): boolean {
    const { from, text } = changes[k];
    const start = from + growth(changes.slice(0, k).filter(picked));
    return tree.slots.some(
        ({ span }) => span.start < start && start + text.length < span.end,
    );
}

/** The statement that the code of change `k` is in, with `picked` made. */
function statementAt(
    { tree }: Patch,
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
): PatchSlotNode | undefined {
    const { from, text } = changes[k];
    const start = from + growth(changes.slice(0, k).filter(picked));
    const at = start + (text.length - text.trimStart().length);
    return tree.slots.findLast(
        ({ span }) => span.start <= at && at <= span.end,
    );
}
