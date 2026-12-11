/**
 * The Params pages: each step's column is a bar whose height picks a value.
 * The lowest bar is the first value; a step at its default shows the bar of
 * its default.
 */
import type { StepParam } from './gestures';
import { stepInLoop, type GridStep } from './model';

export type ParamPage = StepParam | 'loops';

export interface ParamPageInfo {
    /** The value of each bar height, lowest first. */
    values: number[];
    /** The value a step without the setting has. */
    fallback: number;
}

export const PARAM_PAGES: Record<ParamPage, ParamPageInfo> = {
    chance: { fallback: 1, values: [1, 2, 3, 4, 5, 6].map((k) => k / 6) },
    loops: { fallback: 1, values: [1, 2, 3, 4, 5, 6] },
    ratchet: { fallback: 1, values: [1, 2, 3, 4] },
    velocity: { fallback: 5, values: [1.25, 2, 2.75, 3.5, 4.25, 5] },
};

/** The page each of the first columns picks while P is held. */
export const PARAM_PAGE_ORDER: ParamPage[] = [
    'velocity',
    'ratchet',
    'chance',
    'loops',
];

/** The index of the value nearest `value` on `page`. */
function nearest(page: ParamPage, value: number): number {
    const { values } = PARAM_PAGES[page];
    let best = 0;
    values.forEach((v, i) => {
        if (Math.abs(v - value) < Math.abs(values[best] - value)) {
            best = i;
        }
    });
    return best;
}

/** The bar height `step` shows on `page`, as the lens shows `loop`; null for
 *  a step with no bar (a rest, a tie, a step the grid doesn't take apart). */
export function barValueIndex(
    page: ParamPage,
    step: GridStep,
    loop: number,
): number | null {
    if (page === 'loops') {
        return step.kind === 'loop'
            ? nearest(page, step.loops.length)
            : step.kind === 'played'
              ? 0
              : null;
    }
    const shown = stepInLoop(step, loop);
    if (shown.kind !== 'played') {
        return null;
    }
    const value =
        page === 'velocity'
            ? shown.velocity
            : page === 'ratchet'
              ? shown.ratchet
              : shown.chance;
    return nearest(page, value);
}
