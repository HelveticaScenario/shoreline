import {
    applyEdit,
    applyEdits,
    diffEdits,
    type Hunk,
    layoutHunksOf,
} from '@shoreline/lang';
import type { Written } from './backlog';
import {
    type Change,
    commit,
    controlEdit,
    has,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { compose, type Update } from './needs';
import { isSameCode } from './patches';
import { placesOf } from './places';

/**
 * The state after someone formatted the code, and the edits to it that make what
 * else they changed, as undoing a format does to code that has changed since.
 */
export function formatIn(
    state: State,
    made: Written,
): { state: State; rest: Written[] } {
    const live = textOf(state);
    const after = applyEdit(live, made);
    if (isSameCode(live, after)) {
        return { rest: [], state: laidOut(state, live, after) };
    }
    const hunks = layoutHunksOf(live, after).map(({ a, b, from, to }) => ({
        end: to,
        start: from,
        text: after.slice(a, b),
    }));
    const layout = mostOf(hunks, (some) =>
        isSameCode(live, applyEdits(live, some).text),
    );
    const next = applyEdits(live, layout).text;
    return {
        rest: diffEdits(next, after).map((each) => ({ ...made, ...each })),
        state: laidOut(state, live, next),
    };
}

/**
 * `state` with its text laid out as `after`. That is nobody's edit: what others
 * have not played is laid out in their edits, which stay theirs, and the rest is
 * laid out in what plays too, but for what would change what plays or what an
 * update does.
 */
function laidOut(state: State, live: string, after: string): State {
    const pieces = layoutHunksOf(live, after).flatMap((hunk) =>
        partsOf(hunk, live, after),
    );
    const write = (playing: ReadonlySet<TextEdit>) =>
        pieces.reduceRight((next, piece) => {
            const written = writeIn(next, piece);
            return playing.has(piece)
                ? commit(
                      written,
                      (change) =>
                          change.owner === NOBODY && !has(next.changes, change),
                  )
                : written;
        }, state);
    const whole = write(new Set(pieces));
    if (keeperOf(state)(whole)) {
        return whole;
    }
    const keeps = keeperOf(write(new Set()));
    return write(
        new Set(mostOf(pieces, (some) => keeps(write(new Set(some))))),
    );
}

/**
 * As many of `all`, in order, as are fine together. One can need the one before
 * it, as the two quotes of a string do.
 */
function mostOf<T>(
    all: readonly T[],
    isFine: (some: readonly T[]) => boolean,
): readonly T[] {
    let left: readonly T[] = [];
    const add = (found: readonly T[], some: readonly T[]): readonly T[] => {
        const both = [...found, ...some];
        if (some.length === 0 || isFine(both)) {
            return both;
        }
        if (some.length === 1) {
            const pair = [...found, ...left, ...some];
            const isPair = left.length > 0 && isFine(pair);
            left = isPair ? [] : some;
            return isPair ? pair : found;
        }
        const half = Math.ceil(some.length / 2);
        return add(add(found, some.slice(0, half)), some.slice(half));
    };
    return add([], all);
}

/** Whether what plays, and each update of `state`, plays the same. */
function keeperOf(state: State): (next: State) => boolean {
    const owners = new Set(state.changes.map(({ owner }) => owner));
    owners.delete(NOBODY);
    const updatesOf = (each: State) =>
        [...owners].map((owner) => compose({ ...each, followed: [] }, owner));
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
            (isBlank(old) === isBlank(text) ||
                // A line break can end a statement in place of a `;`.
                (old === ';' && olds.length <= news.length) ||
                (text === ';' && news.length <= olds.length));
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

/** Whether a cell is in place of code that plays. */
const isReplacing = ({ change }: Cell) =>
    change !== null && (change.from < change.to || change.owner === NOBODY);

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
        // Space goes with new code after it, and all else with what plays.
        const next = isBlank(text) && near.find((each) => start < each.end);
        const cell =
            next && !(next.start === start && isReplacing(next))
                ? next
                : near.findLast(
                      (each) => isOpen(each) && (!next || each.k === next.k),
                  );
        return writeAt(state, made, cell ?? near[0]);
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
    controlEdit(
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
