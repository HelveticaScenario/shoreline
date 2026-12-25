import type { FacetParamResolver } from '@shoreline/lang';
import {
    around,
    type Change,
    growth,
    type Habits,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
    type,
    updateOf,
} from './changes';
import { readPatch } from './patches';
import { isWord, placeBeside } from './placing';
import { settle } from './settle';
import { give } from './telling';

/** An edit, with who made it. */
export interface Typed extends TextEdit {
    readonly author: string;
}

/** The state after an edit. */
export function typeIn(
    state: State,
    typed: Typed,
    paramResolver: FacetParamResolver | undefined,
): State {
    const { author, start } = typed;
    return type(state, typed, author, habitsOf(state, typed), (plain) =>
        giveBack(
            settle(placeBeside(plain, author, start), author, paramResolver),
            typed,
        ),
    );
}

/**
 * Code put back with a change of someone else's in it, as undoing its deletion
 * does, gives them that change back.
 */
function giveBack(state: State, { author, text }: Typed): State {
    return state.changes.reduce((now, change, k) => {
        const was =
            change.owner === author &&
            text.length > change.text.length &&
            text.includes(change.text)
                ? state.taken.findLast(
                      (each) =>
                          each.from === change.from &&
                          each.to === change.to &&
                          each.text === change.text,
                  )
                : undefined;
        return was ? give(now, k, was.owner) : now;
    }, state);
}

/** Whether a deletion leaves its author's update unreadable where it is. */
function isUndone(state: State, change: Change): boolean {
    const own = state.changes.filter(({ owner }) => owner === change.owner);
    const at = change.from + growth(own.slice(0, own.indexOf(change)));
    return (
        change.text === '' &&
        readPatch(updateOf(state, (each) => own.includes(each))).broken.some(
            ({ end, start }) => start <= at && at <= end,
        )
    );
}

function habitsOf(state: State, { author, end, start, text }: Typed): Habits {
    const { changes, playing } = state;
    const live = textOf(state);
    const before = live[start - 1];
    const after = live[end];
    // On the line it is typed on, an edit stays with the code before it.
    const isBefore = before !== undefined && before !== '\n';
    const canJoin = (change: Change, isDeletion: boolean, isLeft: boolean) => {
        const isOneWord =
            !isDeletion &&
            (isLeft
                ? isWord(before) && isWord(text[0] ?? after)
                : isWord(after) && isWord(text.at(-1) ?? before));
        const isLine =
            isDeletion &&
            start === end &&
            playing.slice(change.from, change.to).includes('\n');
        // Code deleted beside what they changed before is a change of its own,
        // unless both are parts of a deletion that is not done yet.
        const isApart = isLine || (text === '' && !isUndone(state, change));
        return (
            isOneWord ||
            change.owner === NOBODY ||
            (change.owner === author && !isApart)
        );
    };
    // The changes that end where the edit starts, and that start where it ends,
    // each in the order they are from it.
    const lefts: [Change, boolean][] = [];
    const rights: [Change, boolean][] = [];
    let shift = 0;
    for (const change of changes) {
        const first = change.from + shift;
        const last = first + change.text.length;
        shift += growth([change]);
        const isDeletion = first === last;
        const isAtPoint = isDeletion && start === end;
        if (last === start && !(isAtPoint && isBefore)) {
            lefts.unshift([change, canJoin(change, isDeletion, true)]);
        } else if (first === end) {
            rights.push([change, canJoin(change, isDeletion, false)]);
        }
    }
    const joining = new Set<Change>();
    for (const side of [lefts, rights]) {
        const until = side.findIndex(([, joins]) => !joins);
        for (const [change] of side.slice(
            0,
            until === -1 ? undefined : until,
        )) {
            joining.add(change);
        }
    }
    const nearby = {
        ceiling: (at: number) => at,
        floor: (at: number) => at,
        joins: (change: Change) => joining.has(change),
        precedes: () => isBefore,
    };
    return withWords(state, { end, start, text }, nearby);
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
