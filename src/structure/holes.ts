import { tokenize } from './tokens';

/** A `_` standing for code still to be written, and a space before it. */
export const HOLE_AHEAD = /^ ?_(?![\p{ID_Continue}$])/u;

/** What typing `?` or a declaration word leaves to be filled in. */
export const FORM_AHEAD = /^ ?_ (?:=>?|:) _(?![\p{ID_Continue}$])/u;

/** Every `_` that stands for missing code, as `[start, end]` offsets. */
export function holesIn(source: string): [number, number][] {
    const tokens = tokenize(source);
    const holes: [number, number][] = [];
    const open: number[] = [];
    tokens.forEach(({ end, start, text }, i) => {
        if (text === '_' && tokens[i + 1]?.text !== '=>') {
            holes.push([start, end]);
        } else if ('([{'.includes(text) && text !== '') {
            open.push(holes.length);
        } else if (')]}'.includes(text) && text !== '') {
            const first = open.pop() ?? 0;
            if (text === ')' && tokens[i + 1]?.text === '=>') {
                // A parameter can be called `_`.
                holes.length = first;
            }
        }
    });
    return holes;
}

/** Why a patch with holes cannot run, or null if it has none. */
export function unfinishedCode(source: string): string | null {
    const lines = holesIn(source).map(
        ([start]) => source.slice(0, start).split('\n').length,
    );
    const [first, ...others] = new Set(lines);
    if (first === undefined) {
        return null;
    }
    const where =
        others.length > 0
            ? `lines ${[first, ...others].join(', ')}`
            : `line ${first}`;
    return `Still to be written: fill in each _ (${where}), then update again.`;
}
