import type { Hunk } from '@shoreline/lang';
import type { Change } from './changes';
import { withCommas } from './marks';
import type { Patch } from './patches';
import type { Units } from './units';

/** How someone's update reads. */
export interface Read {
    readonly now: Patch;
    /** Where that has commas that the update does not. */
    readonly commas: readonly number[];
    readonly told: Units;
    /** How much more of it there is before a change than plays there. */
    readonly before: number;
}

/**
 * Changes in a row of one performer's, with what they wrote right where they
 * deleted something as in place of it, unless it is apart from that.
 */
export function wholesIn(
    run: readonly Change[],
    { before, commas, now, told }: Read,
    playing: string,
): Hunk[] {
    // Code that ends where something broken starts is not in it, nor is what is
    // in the space after it.
    const broken = now.broken.map(({ end, start }) => ({
        end: start + now.source.slice(start, end).trimEnd().length,
        start,
    }));
    const isBroken = ({ a, b }: Hunk) =>
        broken.some(({ end, start }) => (start < b || start === a) && a <= end);
    const wholes: Hunk[] = [];
    let shift = before;
    for (const { from, text, to } of run) {
        const at = from + shift;
        const end = at + text.length;
        const [a, b] = [at, end].map((each) => withCommas(commas, each));
        const whole = { a, b, from, to };
        const prior = wholes.at(-1);
        const both =
            prior?.to === from &&
            !(
                prior.a === prior.b &&
                isOnOtherLine(prior, whole, text, playing, told)
            )
                ? { ...prior, b, to }
                : null;
        if (both && !isBroken(both)) {
            wholes[wholes.length - 1] = both;
        } else {
            wholes.push(whole);
        }
        shift = end - to;
    }
    return wholes;
}

/** Whether what is added after a deletion is on another line than that was. */
function isOnOtherLine(
    gone: Hunk,
    { a, b, from }: Hunk,
    text: string,
    playing: string,
    { added, addedComments }: Units,
): boolean {
    // What is typed at the start of a line is not in place of those above.
    if (/(^|\n)$/.test(playing.slice(0, gone.from))) {
        return (
            text !== '' && !text.includes('\n') && playing[from - 1] === '\n'
        );
    }
    // Nor is a new line in place of what is gone from the end of the last.
    return (
        text.startsWith('\n') &&
        !playing.slice(gone.from, gone.to).includes('\n') &&
        [...added, ...addedComments].some(
            ({ end, start }) => a < start && end <= b,
        )
    );
}
