import { type Hunk, layoutHunksOf, sameProgram } from '@shoreline/lang';
import type { Written } from './backlog';
import {
    type Change,
    has,
    NOBODY,
    play,
    type State,
    type TextEdit,
    textOf,
    turn,
} from './changes';
import { compose, type Update } from './needs';
import { readPatch } from './patches';
import { placesOf } from './places';

/**
 * The state after someone formatted the code. That is nobody's edit: what others
 * have not played is laid out in their edits, which stay theirs, and the rest is
 * laid out in what plays too. Any of it that would change what plays, or what an
 * update does, is left out.
 */
export function formatIn(state: State, made: Written): State {
    const live = textOf(state);
    const after = live.slice(0, made.start) + made.text + live.slice(made.end);
    const pieces = layoutHunksOf(live, after).flatMap((hunk) =>
        partsOf(hunk, live, after),
    );
    const keeps = keeperOf(state);
    const write = (some: readonly TextEdit[]) =>
        some.reduceRight(writeIn, state);
    const layoutOf = ({ changes }: State) =>
        changes.filter(
            (change) => change.owner === NOBODY && !has(state.changes, change),
        );
    const land = (next: State, some: readonly Change[]) => {
        const landing = new Set(some);
        return play(next, (change) => landing.has(change));
    };
    const all = write(pieces);
    const whole = land(all, layoutOf(all));
    if (isSameCode(live, after) && keeps(whole)) {
        return whole;
    }
    const next = write(
        mostOf(pieces, (some) => {
            const written = write(some);
            return isSameCode(live, textOf(written)) && keeps(written);
        }),
    );
    return land(
        next,
        mostOf(layoutOf(next), (some) => keeps(land(next, some))),
    );
}

/** As many of `all`, in order, as are fine together. */
function mostOf<T>(
    all: readonly T[],
    isFine: (some: readonly T[]) => boolean,
): readonly T[] {
    const add = (found: readonly T[], some: readonly T[]): readonly T[] => {
        const both = [...found, ...some];
        if (some.length === 0 || isFine(both)) {
            return both;
        }
        const half = Math.ceil(some.length / 2);
        return some.length === 1
            ? found
            : add(add(found, some.slice(0, half)), some.slice(half));
    };
    return add([], all);
}

function isSameCode(before: string, after: string): boolean {
    const [was, is] = [readPatch(before), readPatch(after)];
    // Code that does not parse can read as code that does.
    return (
        before === after ||
        (was.broken.length === is.broken.length &&
            sameProgram(was.tree.parsed, is.tree.parsed))
    );
}

/** Whether what plays, and each update of `state`, plays the same. */
function keeperOf(state: State): (next: State) => boolean {
    const owners = new Set(state.changes.map(({ owner }) => owner));
    owners.delete(NOBODY);
    const updatesOf = (each: State) =>
        [...owners].map((owner) => compose(each, owner));
    const before = updatesOf(state);
    return (next) =>
        isSameCode(state.playing, next.playing) &&
        updatesOf(next).every((after, i) => isSameUpdate(before[i], after));
}

const isSameUpdate = (before: Update, after: Update): boolean =>
    before.needs.length === after.needs.length &&
    before.needs.every(({ author }, i) => author === after.needs[i].author) &&
    (before.source === null || after.source === null
        ? before.source === after.source
        : isSameCode(before.source, after.source));

const RUNS = /\s+|\S+/g;
const isBlank = (text: string) => text.trim() === '';

/** A hunk as edits that are each only of blank space or only of code. */
function partsOf(
    { a, b, from, to }: Hunk,
    before: string,
    after: string,
): TextEdit[] {
    const olds = before.slice(from, to).match(RUNS) ?? [];
    const news = after.slice(a, b).match(RUNS) ?? [];
    const parts: TextEdit[] = [];
    let start = from;
    while (olds.length > 0 || news.length > 0) {
        const [old, text] = [olds.at(0), news.at(0)];
        const isPair =
            old !== undefined &&
            text !== undefined &&
            isBlank(old) === isBlank(text);
        // Of two that differ, the one with more of its own to come goes alone.
        const isGone = isPair || (old && olds.length >= news.length);
        const isNew = isPair || !isGone;
        const end = start + (isGone ? olds.shift()!.length : 0);
        parts.push({ end, start, text: isNew ? news.shift()! : '' });
        start = end;
    }
    return parts;
}

/** A change, or what plays between two of them, in the text everyone sees. */
interface Cell {
    /** The change, or null for what plays before change `k`. */
    readonly change: Change | null;
    readonly k: number;
    readonly start: number;
    readonly end: number;
}

function cellsOf(state: State): Cell[] {
    const cells: Cell[] = [];
    let at = 0;
    for (const place of placesOf(state.changes)) {
        cells.push({ change: null, end: place.start, k: place.k, start: at });
        cells.push(place);
        at = place.end;
    }
    const { length } = textOf(state);
    return [
        ...cells,
        { change: null, end: length, k: state.changes.length, start: at },
    ];
}

/** `state` with one part of the layout written. */
function writeIn(state: State, made: TextEdit): State {
    const { end, start, text } = made;
    const near = cellsOf(state).filter(
        (cell) => cell.start <= end && start <= cell.end,
    );
    if (start === end) {
        const isOpen = ({ change }: Cell) => change === null;
        // Space goes with the code after it, and a comma with what plays.
        const cell = isBlank(text)
            ? (near.find((each) => start < each.end) ?? near.findLast(isOpen))
            : (near.findLast(isOpen) ?? near[0]);
        return writeAt(state, made, cell!);
    }
    const inside = near.filter(
        (cell) => Math.max(start, cell.start) < Math.min(end, cell.end),
    );
    const live = textOf(state);
    const parts = inside.map((cell) => ({
        cell,
        from: Math.max(start, cell.start),
        to: Math.min(end, cell.end),
    }));
    // One of them takes all of the difference if the others can stay as they
    // are, and otherwise the last has all of the space.
    const taking = parts.findLast(({ from, to }) => {
        const left = live.slice(start, from);
        const right = live.slice(to, end);
        return (
            left.length + right.length <= text.length &&
            text.startsWith(left) &&
            text.endsWith(right)
        );
    });
    if (taking) {
        const { cell, from, to } = taking;
        const own = text.slice(from - start, text.length - (end - to));
        return writeAt(state, { end: to, start: from, text: own }, cell);
    }
    return parts.reduceRight(
        (next, { cell, from, to }, i) =>
            writeAt(
                next,
                {
                    end: to,
                    start: from,
                    text: i === parts.length - 1 ? text : '',
                },
                cell,
            ),
        state,
    );
}

/** Writes layout in a change, which stays its holder's, or as nobody's. */
const writeAt = (state: State, made: TextEdit, { change, k }: Cell): State =>
    turn(
        state,
        made,
        NOBODY,
        {
            ceiling: (at) => at,
            floor: (at) => at,
            joins: (each) => each === change,
            precedes: (each) => state.changes.indexOf(each) >= k,
        },
        (plain) => plain,
    );
