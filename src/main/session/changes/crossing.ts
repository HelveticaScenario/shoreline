import { type Change, rediff, type State } from './changes';
import { bracesAround, mend } from './marks';
import { readPatch } from './patches';
import { swap } from './telling';

/** Whether the whole update of `author` can be read. */
function isReadable(state: State, author: string): boolean {
    const plays = new Set(
        state.changes.filter(({ owner }) => owner === author),
    );
    bracesAround(state, plays).forEach((change) => plays.add(change));
    return readPatch(mend(state, plays).source).broken.length === 0;
}

/**
 * Has all that `author` wrote right beside code that others deleted on the other
 * side of that code, where their update can only be read with it there. The text
 * everyone sees is the same.
 */
export function crossed(state: State, author: string): State {
    const { changes } = state;
    const isNew = (change: Change | undefined) =>
        change?.owner === author && change.from === change.to;
    const isGone = (change: Change | undefined) =>
        change !== undefined && change.owner !== author && change.text === '';
    const isNext = (k: number) => changes[k - 1]?.to === changes[k]?.from;
    /** Moves the changes from `first` up to `last` past as many as there are. */
    const waysPast = (first: number, last: number, by: -1 | 1): State[] => {
        const ways: State[] = [];
        let [from, to] = [first, last];
        let next = state;
        while (
            by < 0
                ? isGone(changes[from - 1]) && isNext(from)
                : isGone(changes[to]) && isNext(to)
        ) {
            for (let i = 0; i < to - from; i++) {
                next = swap(next, by < 0 ? from - 1 + i : to - 1 - i);
            }
            [from, to] = [from + by, to + by];
            ways.push(next);
        }
        return ways;
    };
    const ways = changes.flatMap((change, first) => {
        if (!isNew(change) || (isNew(changes[first - 1]) && isNext(first))) {
            return [];
        }
        let last = first + 1;
        while (isNew(changes[last]) && isNext(last)) {
            last++;
        }
        return [...waysPast(first, last, 1), ...waysPast(first, last, -1)];
    });
    if (ways.length === 0 || isReadable(state, author)) {
        return state;
    }
    return ways.find((each) => isReadable(each, author)) ?? state;
}

/**
 * `state` with each line break that someone deleted and wrote again as the one
 * that was there: what is on either side of it can go or play without it. Only
 * those of `owner` are, if it is given.
 */
export function withBreaks(state: State, owner?: string): State {
    const { changes, playing } = state;
    const k = changes.findIndex((added, i) => {
        const gone = changes[i - 1];
        return (
            added.owner === (owner ?? added.owner) &&
            gone?.owner === added.owner &&
            gone.to === added.from &&
            gone.text === '' &&
            added.text.startsWith('\n') &&
            playing.slice(gone.from, gone.to).endsWith('\n')
        );
    });
    if (k === -1) {
        return state;
    }
    const [gone, added] = [changes[k - 1], changes[k]];
    const told = rediff(
        state,
        [k - 1, k + 1],
        [gone.from, added.to],
        [
            { ...gone, to: gone.to - 1 },
            { ...added, text: added.text.slice(1) },
        ].filter(({ from, text, to }) => from < to || text !== ''),
    );
    return told === state ? state : withBreaks(told, owner);
}
