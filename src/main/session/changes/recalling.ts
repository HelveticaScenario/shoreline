import { type Change, has, isAlike, recall, type State } from './changes';
import { isSeparator } from './telling';

/**
 * `state`, with every way to tell each change that was taken remembered, such
 * as with the line break before a line or the one after it. Once code beside it
 * is edited, only some of them are left.
 */
export function remembered(state: State): State {
    const { changes, playing, taken } = state;
    const all: Change[] = [];
    for (const change of taken) {
        const ways = waysOf(playing, change);
        const isMade = ways.some((way) =>
            changes.some((each) => isAlike(each, way)),
        );
        all.push(...(isMade ? [] : ways.filter((way) => !has(all, way))));
    }
    const isSame =
        all.length === taken.length && all.every((way) => has(taken, way));
    return isSame ? state : recall(state, all);
}

/**
 * An insertion or a deletion wherever it can be told, last to first: the later
 * of those remembered are given back first, and `.lpf(1)` before `lpf(1).`.
 */
export function waysOf(playing: string, change: Change): Change[] {
    const ways = [change];
    for (
        let prior = slid(playing, change, -1);
        prior;
        prior = slid(playing, prior, -1)
    ) {
        ways.push(prior);
    }
    for (
        let next = slid(playing, change, 1);
        next;
        next = slid(playing, next, 1)
    ) {
        ways.unshift(next);
    }
    return ways;
}

/** An insertion or a deletion told one separator on or back, if it can be. */
function slid(playing: string, change: Change, by: -1 | 1): Change | null {
    const { from, text, to } = change;
    if (from < to && text !== '') {
        return null;
    }
    const code = text || playing.slice(from, to);
    const [edge, passed] =
        by === 1 ? [code[0], playing[to]] : [code.at(-1), playing[from - 1]];
    if (!passed || passed !== edge || !isSeparator(passed)) {
        return null;
    }
    const slidOn =
        by === 1 ? text.slice(1) + passed : passed + text.slice(0, -1);
    return {
        ...change,
        from: from + by,
        text: text && slidOn,
        to: to + by,
    };
}
