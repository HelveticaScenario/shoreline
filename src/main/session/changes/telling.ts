import type { Change, State } from './changes';

/** Other ways to tell the same changes. None alters the text everyone sees. */

/** What can go before or after code: `lpf(1).` before `hpf` is `.lpf(1)`. */
export const isSeparator = (text: string) => /^[\s,.]*$/.test(text);

/** Change `k` given to `owner`. */
export function give(state: State, k: number, owner: string): State {
    const { changes } = state;
    return { ...state, changes: changes.with(k, { ...changes[k], owner }) };
}

/** Changes `k` and the one after it, side by side and by one performer, as one. */
export function asOne(state: State, k: number): State {
    const { changes } = state;
    const [one, other] = changes.slice(k, k + 2);
    const both = { ...one, text: one.text + other.text, to: other.to };
    return { ...state, changes: changes.toSpliced(k, 2, both) };
}

/**
 * Changes `k` and the one after it in the other order: an insertion and a
 * deletion side by side, of which either can come first. Left as they are if
 * they are not that.
 */
export function swap(state: State, k: number): State {
    const { changes } = state;
    const [one, other] = changes.slice(k, k + 2);
    const isInsertion = (change: Change) => change.from === change.to;
    if (
        !one ||
        !other ||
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

/** `state` without changes in a row that leave there what plays there. */
export function withoutNone(state: State): State {
    const { changes, playing } = state;
    for (let i = 0; i < changes.length; i++) {
        let text = '';
        for (let j = i; changes[j]; j++) {
            if (j > i && changes[j].from !== changes[j - 1].to) {
                break;
            }
            text += changes[j].text;
            if (text === playing.slice(changes[i].from, changes[j].to)) {
                const rest = changes.toSpliced(i, j - i + 1);
                return withoutNone({ ...state, changes: rest });
            }
        }
    }
    return state;
}
