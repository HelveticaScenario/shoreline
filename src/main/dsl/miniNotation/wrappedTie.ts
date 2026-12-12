/**
 * Note-mode `$grid` steps that start with `_` hold their last note through
 * the end of the loop into its start. Mini-notation has no step before the
 * first to hold, so they play as the steps from that note on, then the rest,
 * played late by the steps before it: the source and its spans stay as
 * written.
 */
import type { MiniAST } from './ast';
import { MiniParseError } from './parser';

/** `steps` (the text between `<` and `>*N`) with its leading `_` steps
 *  written as rests of the same length, and how many there are. */
export function leadingTiesAsRests(steps: string): {
    text: string;
    ties: number;
} {
    let ties = 0;
    const text = steps.replace(/^(\s*_(?=\s|$))+/, (run) =>
        run.replace(/_/g, () => {
            ties++;
            return '~';
        }),
    );
    return { text, ties };
}

/**
 * The steps `ast` of `<steps>*stepsPerCycle`, whose first `ties` steps are
 * rests standing in for ties, started from its last note held through them,
 * and the cycles it plays late by. Throws when the last step plays nothing to
 * hold.
 */
export function wrapLeadingTies(
    ast: MiniAST,
    ties: number,
    stepsPerCycle: number,
): { ast: MiniAST; late: [number, number] } {
    const [loop, speed] = 'Fast' in ast ? ast.Fast : [null, null];
    const entries = loop && 'SlowCat' in loop ? loop.SlowCat : null;
    const last = entries?.at(-1);
    if (
        !speed ||
        !entries ||
        !last ||
        'Rest' in last[0] ||
        entries.length <= ties
    ) {
        throw new MiniParseError(
            '`_` at the start holds the last note through the end of the loop, but the last step plays nothing',
        );
    }
    const held = last[1] ?? 1;
    const length = entries.reduce((n, [, weight]) => n + (weight ?? 1), 0);
    const rotated: Array<[MiniAST, number | null]> = [
        [last[0], held + ties],
        // These steps now play in the loop after the one they were written
        // in, so each `<…>` step moves on an entry to play as written.
        ...entries
            .slice(ties, -1)
            .map(([step, weight]): [MiniAST, number | null] => [
                nextLoop(step),
                weight,
            ]),
    ];
    return {
        ast: { Fast: [{ SlowCat: rotated }, speed] },
        late: [length - held, stepsPerCycle],
    };
}

/** `step` with each `<…>` in it starting from its second entry. */
function nextLoop(step: MiniAST): MiniAST {
    if ('SlowCat' in step) {
        const [first, ...rest] = step.SlowCat;
        return { SlowCat: first ? [...rest, first] : [] };
    }
    if ('Fast' in step) {
        return { Fast: [nextLoop(step.Fast[0]), step.Fast[1]] };
    }
    if ('Degrade' in step) {
        const [inner, seed, chance] = step.Degrade;
        return { Degrade: [nextLoop(inner), seed, chance] };
    }
    if ('Velocity' in step) {
        return { Velocity: [nextLoop(step.Velocity[0]), step.Velocity[1]] };
    }
    return step;
}
