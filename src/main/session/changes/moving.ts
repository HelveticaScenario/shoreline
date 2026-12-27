import type { FacetParamResolver, SourceEdit } from '@shoreline/lang';
import { holderOf, movesIn } from './adding';
import {
    type Change,
    move,
    NOBODY,
    play,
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
        ? play(state, (change) => change === written)
        : withMoves(state, movesIn(state.playing, playing), paramResolver);
}

/** `state` once `edits` to what plays do, with the text everyone sees as it was. */
export const withMoves = (
    state: State,
    edits: readonly SourceEdit[],
    paramResolver: FacetParamResolver | undefined,
): State =>
    edits.reduceRight((next, { end, start, text }) => {
        const holder = start === end ? holderOf(next, start, text) : NOBODY;
        const moved = move(next, [start, end], text, holder, isLine);
        return holder === NOBODY ? moved : settle(moved, holder, paramResolver);
    }, state);

/** Whether a change starts a line, so that nothing before it is added to it. */
const isLine = ({ text }: Change) => text.startsWith('\n');
