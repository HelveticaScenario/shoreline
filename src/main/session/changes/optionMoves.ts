import type { Written } from './backlog';
import { type Change, edit, has, NOBODY, rediff, type State } from './changes';
import { followedIn } from './following';
import { isOption } from './finding';
import { movedIn } from './halves';
import { goneFrom, type Item, type Tracked } from './items';
import { placesOf } from './places';
import { give } from './telling';

/**
 * An option that someone moved is one edit: whoever changes it holds that it is
 * gone from where it plays too, and gives both back. An update never needs
 * someone else's for one.
 */

/**
 * `state` with whoever holds a moved option after `made` holding all of its move:
 * its author if they changed or deleted it, or whoever they gave it back to.
 */
export function wholeOptions(state: Tracked, { author }: Written): Tracked {
    const followed = followedIn(state.followed);
    const isTheirs = ({ owner }: Change) =>
        owner !== author && owner !== NOBODY;
    const taken = [
        ...movedIn(state)
            .filter(({ made }) => made.change.owner === author)
            .map(({ gone }) => gone),
        ...goneFrom(state).filter(
            (gone) => !gone.isInside && followed(gone)?.by === author,
        ),
    ]
        .filter(({ change, item }) => isOption(item) && isTheirs(change))
        .map(({ item }) => item);
    const next = taken.reduce<State>(
        (now, item) => takenBy(now, item, author),
        state,
    );
    const back = movedIn(state).filter(
        ({ gone: { change, item }, made }) =>
            isOption(item) &&
            change.owner === author &&
            isTheirs(made.change) &&
            has(state.taken, { ...change, owner: made.change.owner }),
    );
    const { followed: same } = state;
    return {
        ...back.reduce(
            (now, { gone, made }) =>
                handedTo(now, gone.change, author, made.change.owner),
            next,
        ),
        followed: same,
    };
}

/** `state` with `item`, which someone else took away, taken away by `author`. */
function takenBy(state: State, item: Item, author: string): State {
    const apart = itemApart(state, item);
    const change = apart.changes.find(
        ({ from, text, to }) =>
            text === '' && from <= item.start && item.end <= to,
    );
    return change ? handedTo(apart, change, author, author) : state;
}

/** `state` with a deletion that is an edit of `author`'s from then on `owner`'s. */
function handedTo(
    state: State,
    change: Change,
    author: string,
    owner: string,
): State {
    const place = placesOf(state.changes).find((each) =>
        has([each.change], change),
    );
    if (!place) {
        return state;
    }
    const { k, start } = place;
    return edit(
        state,
        { end: start, start, text: '' },
        author,
        {
            ceiling: (at) => at,
            floor: (at) => at,
            joins: (each) => each === place.change,
            precedes: () => false,
        },
        (plain) => (owner === author ? plain : give(plain, k, owner)),
    );
}

/** `state` with what takes `item` away told apart from what else that does. */
function itemApart(state: State, item: Item): State {
    const { changes, playing } = state;
    const k = changes.findIndex(
        ({ from, to }) => from <= item.start && item.end <= to,
    );
    if (k === -1) {
        return state;
    }
    const { from, owner, text, to } = changes[k];
    const before = /[\s,]*$/.exec(playing.slice(from, item.start))![0];
    const after = /^[\s,]*/.exec(playing.slice(item.end, to))![0];
    // The comma that goes with it is the one after it, or before the last one.
    const isLast = !after.includes(',');
    const first = item.start - (isLast ? before.length : 0);
    const last = item.end + after.length;
    return rediff(
        state,
        [k, k + 1],
        [from, to],
        [
            { from, owner, text: '', to: first },
            { from: first, owner, text: '', to: last },
            { from: last, owner, text, to },
        ].filter((each) => each.from < each.to || each.text !== ''),
    );
}
