import { codePieces } from '@shoreline/lang';
import type { Written } from './backlog';
import { apart, type Change, has, type State } from './changes';

/** Other ways to tell the same changes. None alters the text everyone sees. */

/** What can go before or after code: `lpf(1).` before `hpf` is `.lpf(1)`. */
export const isSeparator = (text: string) => /^[\s,.]*$/.test(text);

/** Code without the commas and the space around it. */
export const entryIn = (text: string) =>
    text.replaceAll(/^[\s,]+|[\s,]+$/g, '');

/** How many more brackets some code opens than it closes. */
export const depthOf = (code: string) =>
    codePieces(code)
        .pieces.map(({ text }) =>
            /^[([{]$/.test(text) ? 1 : /^[)\]}]$/.test(text) ? -1 : 0,
        )
        .reduce((depth: number, by) => depth + by, 0);

/** Whether some code closes every bracket that it opens, and no other. */
export const isWhole = (code: string): boolean =>
    depthOf(code) === 0 &&
    codePieces(code).pieces.every(
        ({ closes, text }) => closes !== undefined || !/^[)\]}]$/.test(text),
    );

/** Whether what plays in one stretch is in brackets that are in another one. */
export const isInBrackets = (
    playing: string,
    inner: Pick<Change, 'from' | 'to'>,
    outer: Pick<Change, 'from' | 'to'>,
): boolean =>
    codePieces(playing).pieces.some(({ closes, end }, _, pieces) => {
        const start = pieces[closes ?? -1]?.start ?? inner.from;
        return (
            outer.from <= start &&
            start < inner.from &&
            inner.to < end &&
            end <= outer.to
        );
    });

export const isWord = (char: string | undefined) =>
    char !== undefined && /[\w$]/.test(char);

/**
 * Whether change `k` leaves a line for its author to go on on: it ends with a
 * line break, and does not only write anew the line that they deleted after it.
 */
export function startsLine({ changes, playing }: State, k: number): boolean {
    const [change, next] = [changes[k], changes.at(k + 1)];
    const isAnew =
        next?.owner === change.owner &&
        next.from === change.to &&
        playing.slice(next.from, next.to).endsWith('\n');
    return change.text.endsWith('\n') && !isAnew;
}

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

/** Whether telling an edit to `state` can alter a change: its author's, or one beside it. */
export function isOpenTo(
    state: State,
    made: Written,
): (change: Change) => boolean {
    const far = apart(state, made);
    return (change) => change.owner === made.author || !has(far, change);
}

/**
 * `state` without changes in a row that leave there what plays there, of those
 * that `isAny` has.
 */
export function withoutNone(
    state: State,
    isAny: (change: Change) => boolean,
): State {
    const { changes, playing } = state;
    for (let i = 0; i < changes.length; i++) {
        let text = '';
        for (let j = i; changes[j]; j++) {
            if (
                !isAny(changes[j]) ||
                (j > i && changes[j].from !== changes[j - 1].to)
            ) {
                break;
            }
            text += changes[j].text;
            if (text === playing.slice(changes[i].from, changes[j].to)) {
                const rest = changes.toSpliced(i, j - i + 1);
                return withoutNone({ ...state, changes: rest }, isAny);
            }
        }
    }
    return state;
}
