import type { FacetParamResolver, SourceEdit } from '@shoreline/lang';
import { holderOf, movesIn, setterOf } from './adding';
import {
    type Change,
    commit,
    NOBODY,
    rebase,
    type State,
    updateOf,
} from './changes';
import { settle } from './settle';

/** `state` once `playing` plays, with the text everyone sees as it was. */
export function playAs(
    state: State,
    playing: string,
    paramResolver?: FacetParamResolver,
): State {
    if (playing === state.playing) {
        return state;
    }
    // The control wrote its value in the text before it was heard to move.
    const written = state.changes.find(
        (change) => updateOf(state, (each) => each === change) === playing,
    );
    return written
        ? commit(state, (change) => change === written)
        : withMoves(state, movesIn(state.playing, playing), paramResolver);
}

/** `state` once `edits` to what plays do, with the text everyone sees as it was. */
export const withMoves = (
    state: State,
    edits: readonly SourceEdit[],
    paramResolver: FacetParamResolver | undefined,
): State =>
    edits.reduceRight((next, { end, start, text }) => {
        if (start < end) {
            return rebase(next, [start, end], text, NOBODY, isLine);
        }
        const [, open, options, close] = OPTIONS_CALL.exec(text) ?? [];
        if (!options || !setterOf(next, start, text)) {
            return withAdded(next, start, text, isLine, paramResolver);
        }
        // Whoever has typed the call is not who has the option in it.
        const call = open + close;
        const called = withAdded(next, start, call, isLine, paramResolver);
        const at = start + open.length;
        return withAdded(called, at, options, () => false, paramResolver);
    }, state);

/** `state` once `added` plays at `at`, before the code there that `follows` picks. */
function withAdded(
    state: State,
    at: number,
    added: string,
    follows: (change: Change) => boolean,
    paramResolver: FacetParamResolver | undefined,
): State {
    const holder = holderOf(state, at, added);
    const moved = rebase(state, [at, at], added, holder, follows);
    return holder === NOBODY ? moved : settle(moved, holder, paramResolver);
}

/** A call that a control adds for the options in it. */
const OPTIONS_CALL = /^(\.track\(\{)(.+)(\}\))$/s;

/** Whether a change starts a line, so that nothing before it is added to it. */
const isLine = ({ text }: Change) => text.startsWith('\n');
