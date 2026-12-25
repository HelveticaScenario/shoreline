import type { FacetParamResolver } from '@shoreline/lang';
import type { EditKind } from '../../../shared/sessionTypes';
import {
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
import { isWord, placeBeside, withWords } from './placing';
import { settle } from './settle';

/** An edit, with who made it and how. */
export interface Written extends TextEdit {
    readonly author: string;
    readonly kind: EditKind;
}

/** The state after someone typed an edit. */
export function typeIn(
    state: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    return type(state, made, made.author, habitsOf(state, made), (plain) =>
        tidy(plain, made, paramResolver),
    );
}

/** Tells an edit as one change for each thing its author edited. */
export const tidy = (
    plain: State,
    { author, start }: Written,
    paramResolver: FacetParamResolver | undefined,
): State => settle(placeBeside(plain, author, start), author, paramResolver);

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

export function habitsOf(
    state: State,
    { author, end, kind, start, text }: Written,
): Habits {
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
        // unless both are parts of a deletion that is not done yet. What they
        // undo goes in the change that they made there.
        const isApart =
            kind !== 'undo' &&
            (isLine || (text === '' && !isUndone(state, change)));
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
