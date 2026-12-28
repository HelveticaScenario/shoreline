import type { FacetParamResolver, Hunk } from '@shoreline/lang';
import {
    type Change,
    growth,
    has,
    rediff,
    type State,
    updateOf,
} from './changes';
import { dividerOf, type Limits, plainly } from './dividing';
import { readPatch } from './patches';
import { bracesAround, legible, withoutCommas } from './marks';
import { meets } from './places';
import { entryIn, isSeparator, isWhole } from './telling';
import { type Unit, type Units, unitsOf } from './units';
import { type Read, wholesIn } from './wholes';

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
    const own = new Set(
        state.changes.filter((change) => change.owner === author),
    );
    const { read: both } = readWith(state, own);
    const text = updateOf(state, (change) => both.has(change));
    const { commas, source } = legible(state, both);
    const now = readPatch(source);
    const played = readPatch(state.playing);
    const made = state.changes.filter((change) => both.has(change));
    const told = unitsOf(played, now, made, paramResolver);
    let next = state;
    let end = state.changes.length;
    while (end > 0) {
        const isTold = (k: number) =>
            state.changes[k].owner === author && !isNewEntry(state, k);
        if (!isTold(end - 1)) {
            end--;
            continue;
        }
        let start = end - 1;
        while (start > 0 && isTold(start - 1)) {
            start--;
        }
        const before = growth(
            state.changes.slice(0, start).filter((each) => both.has(each)),
        );
        next = settleRun(next, [start, end], {
            before,
            commas,
            now,
            text,
            told,
        });
        end = start;
    }
    return next;
}

/**
 * Whether change `k` is a new list entry apart from one beside it that its author
 * changed: told by how they read, `$sine('a')` before `$sine('g')` could be what
 * the playing `$sine('e')` was changed into.
 */
function isNewEntry({ changes, playing }: State, k: number): boolean {
    const { from, owner, text, to } = changes[k];
    const isEntry =
        from === to &&
        /^\s*,|,\s*$/.test(text) &&
        !/^[\w$]+\s*:/.test(entryIn(text)) &&
        isWhole(text);
    return (
        isEntry &&
        [changes.at(k + 1), k > 0 ? changes[k - 1] : undefined].some(
            (each) =>
                each?.owner === owner &&
                each.text !== '' &&
                each.from < each.to &&
                (to < each.from || each.to < from) &&
                !/[\n]/.test(
                    playing.slice(
                        Math.min(to, each.to),
                        Math.max(from, each.from),
                    ),
                ),
        )
    );
}

/**
 * What someone's changes are read with: the braces of someone else that they put
 * code in. Where that does not parse, it is only their own, as a brace beside it
 * is one too many, or all that is new there, as one of theirs is missing.
 */
function readWith(
    state: State,
    own: ReadonlySet<Change>,
): { isMended: boolean; read: ReadonlySet<Change> } {
    const inBraces = new Set([...own, ...bracesAround(state, own)]);
    const isLegible = (changes: ReadonlySet<Change>) =>
        readPatch(legible(state, changes).source).broken.length === 0;
    if (isLegible(inBraces)) {
        return { isMended: false, read: inBraces };
    }
    const beside = state.changes.filter((change) => isBeside(change, own));
    const mended = [own, new Set([...own, ...beside])].find(
        (each) => each.size !== inBraces.size && isLegible(each),
    );
    return { isMended: mended !== undefined, read: mended ?? inBraces };
}

/** Whether new code is in one place with some of `changes`. */
const isBeside = ({ from, to }: Change, changes: Iterable<Change>): boolean =>
    from === to &&
    [...changes].some((each) => each.from === from && each.to === from);

/** Has the code of others settled that parses with what `author` wrote there. */
export function settleBeside(
    state: State,
    author: string,
    paramResolver: FacetParamResolver | undefined,
): State {
    const changesOf = (owner: string) =>
        new Set(state.changes.filter((change) => change.owner === owner));
    const own = changesOf(author);
    const owners = state.changes
        .filter((change) => !own.has(change) && isBeside(change, own))
        .map(({ owner }) => owner);
    return [...new Set(owners)]
        .filter((owner) => readWith(state, changesOf(owner)).isMended)
        .reduce(
            (settled, owner) => settle(settled, owner, paramResolver),
            state,
        );
}

/** Their update as it is, and as it is read. */
interface Reading extends Read {
    readonly text: string;
}

/** Settles changes `first` up to `last`, with nobody else's between them. */
function settleRun(
    state: State,
    [first, last]: readonly [number, number],
    { before, commas, now, text: update, told }: Reading,
): State {
    const { changes, playing } = state;
    const run = changes.slice(first, last);
    const { owner } = run[0];
    const least = changes.at(first - 1)?.to ?? 0;
    const limits: Limits = {
        least: first === 0 ? 0 : least,
        most: changes.at(last)?.from ?? playing.length,
    };
    const { divide, unmix } = dividerOf(playing, now, told);
    const wholes = wholesIn(run, { before, commas, now, told }, playing);
    const divided = aligned(wholes, told).flatMap((whole, i, all) =>
        divide(whole, i > 0 ? all[i - 1].to : limits.least),
    );
    const groups = unmix(
        joined(
            closed(divided, playing),
            told.units,
            limits,
            wholes[0].a - wholes[0].from,
        )
            .flatMap((each) => tight(each, told.units, playing, now.source))
            .map((each) => plainly(each, playing, now.source)),
        limits,
    );
    const settled = groups
        .map((group) => plainly(group, playing, now.source))
        .map(({ a, b, from, to }) => ({
            from,
            owner,
            text: update.slice(
                withoutCommas(commas, a),
                withoutCommas(commas, b),
            ),
            to,
        }))
        .filter(({ from, text, to }) => text !== playing.slice(from, to));
    const cs = asWritten(settled, run, playing);
    return rediff(
        state,
        [first, last],
        [
            Math.min(run[0].from, groups.at(0)?.from ?? run[0].from),
            Math.max(run.at(-1)!.to, groups.at(-1)?.to ?? 0),
        ],
        cs,
    );
}

/** New statements beside deleted ones, on the side of them that they were in `run`. */
function asWritten(
    cs: readonly Change[],
    run: readonly Change[],
    playing: string,
): Change[] {
    const { slots } = readPatch(playing).tree;
    const isStatement = ({ from, to }: Change) =>
        slots.some(({ span }) => from <= span.start && span.end <= to);
    const out = [...cs];
    for (let i = 0; i + 1 < out.length; i++) {
        const [added, gone] = [out[i], out[i + 1]];
        const wasAfter = { ...added, from: gone.to, to: gone.to };
        if (
            added.from === added.to &&
            gone.from === added.to &&
            gone.text === '' &&
            has(run, gone) &&
            has(run, wasAfter) &&
            isStatement(gone)
        ) {
            [out[i], out[i + 1]] = [gone, wasAfter];
        }
    }
    for (let i = 0; i + 1 < out.length; i++) {
        const gone = out[i];
        const { to } = gone;
        let end = i + 1;
        while (out[end]?.from === to && out[end].to === to) {
            end++;
        }
        const text = out.slice(i + 1, end).map((each) => each.text);
        const wasBefore = { ...gone, text: text.join(''), to: gone.from };
        if (
            gone.text === '' &&
            has(run, gone) &&
            has(run, wasBefore) &&
            isStatement(gone)
        ) {
            out.splice(i, end - i, wasBefore, gone);
        }
    }
    return out;
}

/**
 * Hunks of which none has an entry that another has the played text of, or some
 * of a statement that reads the same as it did.
 */
function aligned(
    hunks: readonly Hunk[],
    { keptEntries, respaced }: Units,
): Hunk[] {
    const out = [...hunks];
    const merge = (one: number, other: number) => {
        const [first, last] = [Math.min(one, other), Math.max(one, other)];
        if (first !== -1 && first < last) {
            const { a, from } = out[first];
            out.splice(first, last - first + 1, { ...out[last], a, from });
        }
    };
    for (const { a, b, from, to } of keptEntries) {
        merge(
            out.findIndex((each) => each.a <= a && b <= each.b),
            out.findIndex((each) => each.from <= from && to <= each.to),
        );
    }
    for (const { a, b, from, to } of respaced) {
        const isIn = (each: Hunk) =>
            a <= each.a && each.b <= b && from <= each.from && each.to <= to;
        merge(out.findIndex(isIn), out.findLastIndex(isIn));
    }
    return out;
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

/** What was changed into something else, apart from the space around the two. */
function tight(
    hunk: Hunk,
    units: readonly Unit[],
    playing: string,
    source: string,
): Hunk[] {
    const isSpace = ({ a, b, from, to }: Hunk) =>
        isSeparator(source.slice(a, b)) && isSeparator(playing.slice(from, to));
    let { a, b, from, to } = hunk;
    const spaces: Hunk[] = [];
    for (const { now, played } of units) {
        const isIn =
            now !== null &&
            played !== null &&
            a <= now.start &&
            now.end <= b &&
            from <= played.start &&
            played.end <= to;
        const before = isIn && { a, b: now.start, from, to: played.start };
        if (before && isSpace(before)) {
            spaces.push(before);
            [a, from] = [before.b, before.to];
        }
        const after = isIn && { a: now.end, b, from: played.end, to };
        if (after && isSpace(after)) {
            spaces.push(after);
            [b, to] = [after.a, after.from];
        }
    }
    return [...spaces, { a, b, from, to }]
        .filter(
            (part) =>
                part.a === a ||
                source.slice(part.a, part.b) !==
                    playing.slice(part.from, part.to),
        )
        .sort((one, other) => one.a - other.a || one.from - other.from);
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
            if (floor <= from && from < whole.from) {
                whole.a -= whole.from - from;
                whole.from = from;
            }
            if (whole.to < to && to <= ceiling) {
                whole.b += to - whole.to;
                whole.to = to;
            }
        }
        groups = groups.toSpliced(first, last - first + 1, whole);
    }
    return groups;
}
