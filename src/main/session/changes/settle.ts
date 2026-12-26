import type { FacetParamResolver, Hunk } from '@shoreline/lang';
import { growth, retell, type State, updateOf } from './changes';
import { dividerOf, type Limits, plainly } from './dividing';
import { type Patch, readPatch } from './patches';
import { meets } from './places';
import { type Unit, type Units, unitsOf } from './units';

/**
 * Tells the changes of `author` as one for each thing they edited: a param, a
 * new module or a new track. Whoever edits any of one then takes all of it,
 * and nothing else. None of this alters the text or anyone's update.
 */
export function settle(
    state: State,
    author: string,
    paramResolver: FacetParamResolver | undefined,
): State {
    const now = readPatch(updateOf(state, ({ owner }) => owner === author));
    const played = readPatch(state.playing);
    const own = state.changes.filter((change) => change.owner === author);
    const told = unitsOf(played, now, own, paramResolver);
    let next = state;
    let end = state.changes.length;
    while (end > 0) {
        if (state.changes[end - 1].owner !== author) {
            end--;
            continue;
        }
        let start = end - 1;
        while (start > 0 && state.changes[start - 1].owner === author) {
            start--;
        }
        next = settleRun(next, [start, end], now, told);
        end = start;
    }
    return next;
}

/** Settles changes `first` up to `last`, with nobody else's between them. */
function settleRun(
    state: State,
    [first, last]: readonly [number, number],
    now: Patch,
    told: Units,
): State {
    const { changes, playing } = state;
    const run = changes.slice(first, last);
    const { owner } = run[0];
    const before = growth(
        changes.slice(0, first).filter((each) => each.owner === owner),
    );
    const least = changes.at(first - 1)?.to ?? 0;
    const limits: Limits = {
        least: first === 0 ? 0 : least,
        most: changes.at(last)?.from ?? playing.length,
    };
    const { divide, unmix } = dividerOf(playing, now, told);
    // Code that ends where something broken starts is not in it.
    const isBroken = ({ a, b }: Hunk) =>
        now.broken.some(
            ({ end, start }) => (start < b || start === a) && a <= end,
        );
    const wholes: Hunk[] = [];
    let shift = before;
    for (const { from, text, to } of run) {
        const a = from + shift;
        const whole = { a, b: a + text.length, from, to };
        const prior = wholes.at(-1);
        // What is typed at the start of a line is not in place of those above.
        const isOnLine =
            text !== '' &&
            !text.includes('\n') &&
            prior?.a === prior?.b &&
            /(^|\n)$/.test(playing.slice(0, prior?.from)) &&
            playing[from - 1] === '\n';
        const both =
            prior?.to === from && !isOnLine
                ? { ...prior, b: whole.b, to }
                : null;
        if (both && !isBroken(both)) {
            wholes[wholes.length - 1] = both;
        } else {
            wholes.push(whole);
        }
        shift = whole.b - to;
    }
    const divided = wholes.flatMap((whole, i) =>
        divide(whole, i > 0 ? wholes[i - 1].to : limits.least),
    );
    const groups = unmix(
        joined(closed(divided, playing), told.units, limits, before).map(
            (each) => plainly(each, playing, now.source),
        ),
        limits,
    );
    const cs = groups
        .map((group) => plainly(group, playing, now.source))
        .map(({ a, b, from, to }) => ({
            from,
            owner,
            text: now.source.slice(a, b),
            to,
        }))
        .filter(({ from, text, to }) => text !== playing.slice(from, to));
    return retell(
        state,
        [first, last],
        [
            Math.min(run[0].from, groups.at(0)?.from ?? run[0].from),
            Math.max(run.at(-1)!.to, groups.at(-1)?.to ?? 0),
        ],
        cs,
    );
}

/**
 * Deletions with a blank stretch between them that the second also ends in, as
 * one that leaves the second stretch: both read the same.
 */
function closed(hunks: readonly Hunk[], playing: string): Hunk[] {
    const out: Hunk[] = [];
    for (const hunk of hunks) {
        const prior = out.at(-1);
        const gap = playing.slice(prior?.to ?? hunk.from, hunk.from);
        const isOne =
            prior?.a === prior?.b &&
            hunk.a === hunk.b &&
            gap !== '' &&
            gap.trim() === '' &&
            playing.slice(hunk.from, hunk.to).endsWith(gap);
        if (prior && isOne) {
            out[out.length - 1] = { ...prior, to: hunk.to - gap.length };
        } else {
            out.push(hunk);
        }
    }
    return out;
}

/** Hunks of one unit as one, over all of it where nobody else's is in the way. */
function joined(
    hunks: readonly Hunk[],
    units: readonly Unit[],
    { least, most }: Limits,
    before: number,
): Hunk[] {
    let groups = [...hunks];
    for (const unit of units) {
        const isOf = ({ a, b, from, to }: Hunk) =>
            meets(unit.now, { end: b, start: a }) ||
            // Code added before a statement is not part of deleting it.
            ((unit.now !== null || from < to) &&
                meets(unit.played, { end: to, start: from }));
        const first = groups.findIndex(isOf);
        if (first === -1) {
            continue;
        }
        const last = groups.findLastIndex(isOf);
        const whole = {
            ...groups[last],
            a: groups[first].a,
            from: groups[first].from,
        };
        if (unit.whole !== 'never') {
            const shiftBefore =
                first === 0
                    ? before
                    : groups[first - 1].b - groups[first - 1].to;
            const shiftAfter = whole.b - whole.to;
            const from = Math.min(
                whole.from,
                unit.played?.start ?? whole.from,
                unit.now ? unit.now.start - shiftBefore : whole.from,
            );
            const to = Math.max(
                whole.to,
                unit.played?.end ?? whole.to,
                unit.now ? unit.now.end - shiftAfter : whole.to,
            );
            const floor = first === 0 ? least : groups[first - 1].to;
            const ceiling = groups.at(last + 1)?.from ?? most;
            const isAround = unit.whole === 'around';
            const start = isAround ? Math.max(from, floor) : from;
            const stop = isAround ? Math.min(to, ceiling) : to;
            if (floor <= start && start < whole.from) {
                whole.a -= whole.from - start;
                whole.from = start;
            }
            if (whole.to < stop && stop <= ceiling) {
                whole.b += stop - whole.to;
                whole.to = stop;
            }
        }
        groups = groups.toSpliced(first, last - first + 1, whole);
    }
    return groups;
}
