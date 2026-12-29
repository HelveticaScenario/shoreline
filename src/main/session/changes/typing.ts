import type { FacetParamResolver } from '@shoreline/lang';
import {
    type Change,
    edit,
    growth,
    type Habits,
    type State,
    textOf,
    updateOf,
} from './changes';
import { isTakenBack, type Written } from './backlog';
import { isBraceOf } from './marks';
import { readPatch } from './patches';
import { placesOf } from './places';
import { placeBeside, withRest, withWords } from './placing';
import { givenBack } from './returning';
import { settle } from './settle';
import {
    depthOf,
    isOpenTo,
    isSeparator,
    isWord,
    startsLine,
    withoutNone,
} from './telling';

/** The state after someone typed an edit. */
export function typeIn(
    state: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    const giveBack = (now: State) => givenBack(state, now, made);
    const isOpen = isOpenTo(state, made);
    const isLoose = (change: Change) =>
        isSeparator(change.text) && isOpen(change);
    return edit(state, made, made.author, habitsOf(state, made), (plain) =>
        giveBack(
            // A comma that is put in and one that is taken out are no edit.
            withoutNone(tidy(giveBack(plain), made, paramResolver), isLoose),
        ),
    );
}

/** Tells an edit as one change for each thing its author edited. */
export const tidy = (
    plain: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
): State =>
    withoutPairs(
        settle(
            withRest(placeBeside(plain, made), made.author),
            made.author,
            paramResolver,
        ),
        made.author,
    );

/**
 * `state` less the code that its author deleted and wrote again with nothing but
 * what is deleted between the two: that is where it was.
 */
function withoutPairs(state: State, author: string): State {
    const { changes, playing } = state;
    for (const [i, gone] of changes.entries()) {
        const code = playing.slice(gone.from, gone.to);
        for (const by of gone.owner === author && gone.text === ''
            ? [1, -1]
            : []) {
            let j = i;
            do {
                j += by;
            } while (changes[j]?.text === '' && isBeside(changes, j, j - by));
            const made = changes[j];
            if (
                made?.owner === author &&
                made.from === made.to &&
                made.text === code &&
                isBeside(changes, j, j - by)
            ) {
                const rest = changes.filter((_, k) => k !== i && k !== j);
                return withoutPairs({ ...state, changes: rest }, author);
            }
        }
    }
    return state;
}

const isBeside = (changes: readonly Change[], i: number, j: number) =>
    changes[Math.min(i, j)]?.to === changes[Math.max(i, j)]?.from;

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

export function habitsOf(state: State, made: Written): Habits {
    const { author, end, start, text } = made;
    const { changes, playing } = state;
    const live = textOf(state);
    const before = live[start - 1];
    const after = live[end];
    // On the line it is typed on, an edit stays with the code before it. A line
    // with nothing on it yet is whoever's who started it.
    const isStarted =
        before === '\n' &&
        (after === undefined || after === '\n') &&
        placesOf(changes).some(
            ({ change, ...place }, k) =>
                place.end === start &&
                change.owner === author &&
                startsLine(state, k),
        );
    // A new entry goes after those deleted where it is, as it does in the text
    // once they are back.
    const isTyping = placesOf(changes).some(
        ({ change, ...place }) =>
            place.start < start &&
            place.end === start &&
            change.owner === author,
    );
    const isEntry =
        !isTyping &&
        // One that ends a call or a list that was started before it is in that.
        depthOf(text) >= 0 &&
        (/^\s*,/.test(text) || /[,[{(]\s*$/.test(live.slice(0, start)));
    const isBefore =
        isStarted || (!isEntry && before !== undefined && before !== '\n');
    // A line goes after the one before it, whoever wrote that anew.
    const isNext = (change: Change) =>
        before === '\n' &&
        change.text.endsWith('\n') &&
        !startsLine(state, changes.indexOf(change));
    const canJoin = (change: Change, isDeletion: boolean, isLeft: boolean) => {
        const isOneWord =
            !isDeletion &&
            (isLeft
                ? isWord(before) && isWord(text[0])
                : isWord(after) && isWord(text.at(-1)));
        const isLine =
            isDeletion &&
            start === end &&
            playing.slice(change.from, change.to).includes('\n');
        // Code deleted beside what they changed before is a change of its own,
        // unless both are parts of a deletion that is not done yet. What they
        // undo goes in the change that they made there.
        const isApart =
            !isTakenBack(made) &&
            (isLine ||
                (isLeft && isNext(change)) ||
                (text === '' && !isUndone(state, change)));
        // The braces of options stay that when code is put beside them.
        const isBrace = !isSeparator(text) && isBraceOf(state, change);
        return isOneWord || (change.owner === author && !isApart && !isBrace);
    };
    // The changes that end where the edit starts, and that start where it ends,
    // each in the order they are from it.
    const lefts: [Change, boolean][] = [];
    const rights: [Change, boolean][] = [];
    for (const { change, ...place } of placesOf(changes)) {
        const isDeletion = place.start === place.end;
        const isAtPoint = isDeletion && start === end;
        if (place.end === start && !(isAtPoint && isBefore)) {
            lefts.unshift([change, canJoin(change, isDeletion, true)]);
        } else if (place.start === end) {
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
