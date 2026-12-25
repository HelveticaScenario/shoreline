import { type Change, fits, read, type State } from './changes';

/** Other ways to tell the same changes. None alters the text everyone sees. */

/**
 * Changes `i` up to `j`, all by one performer, told as `cs`, from `from` up to
 * `to`. Left as they are unless `cs` say the same and are by the same one.
 */
export function retell(
    state: State,
    [i, j]: readonly [number, number],
    [from, to]: readonly [number, number],
    cs: readonly Change[],
): State {
    const { changes, playing } = state;
    const left = changes.slice(0, i);
    const mid = changes.slice(i, j);
    const right = changes.slice(j);
    const isSame =
        fits(left, 0, from) &&
        fits(mid, from, to) &&
        fits(right, to, playing.length) &&
        fits(cs, from, to) &&
        read(playing, cs, from, to) === read(playing, mid, from, to) &&
        [...mid, ...cs].every(({ owner }) => owner === mid.at(0)?.owner);
    return isSame ? { ...state, changes: [...left, ...cs, ...right] } : state;
}

/** Change `k` given to `owner`. */
export function give(state: State, k: number, owner: string): State {
    const { changes } = state;
    return { ...state, changes: changes.with(k, { ...changes[k], owner }) };
}

/**
 * Changes `k` and the one after it in the other order: an insertion and a
 * deletion side by side, of which either can come first. Left as they are if
 * they are not that.
 */
export function swap(state: State, k: number): State {
    const { changes } = state;
    const [one, other] = [changes[k], changes[k + 1]];
    const isInsertion = (change: Change) => change.from === change.to;
    if (
        one.to !== other.from ||
        (one.text !== '' && other.text !== '') ||
        (!isInsertion(one) && !isInsertion(other))
    ) {
        return state;
    }
    const swapped = [
        { ...other, from: one.from, to: one.from + (other.to - other.from) },
        { ...one, from: other.to - (one.to - one.from), to: other.to },
    ];
    return {
        ...state,
        changes: [...changes.slice(0, k), ...swapped, ...changes.slice(k + 2)],
    };
}
