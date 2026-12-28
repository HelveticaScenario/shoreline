/**
 * The way to a new state for code that plays the same in any order. It reads no
 * more of the language than which brackets, strings, patterns and comments a text
 * opens and where an option starts. What it guarantees is proved in
 * `proof/session.dfy`, about functions of the same names: change the two together,
 * and run `pnpm prove`.
 */
import {
    type Change,
    fits,
    has,
    isSame,
    moved,
    read,
    type State,
    textOf,
} from './changes';
import { isAuthorsSame } from './giveBack';
import {
    areApart,
    areEven,
    areOptions,
    isAfter,
    isBefore,
    isBroken,
} from './scans';

/** A stretch that moves whole, such as an option, with others' changes in it. */
export interface Tile {
    readonly from: number;
    readonly to: number;
    readonly cs: readonly Change[];
}

/** The same tiles, where they were in what played and where they are. */
export interface Tiles {
    readonly was: readonly Tile[];
    readonly now: readonly Tile[];
}

/** Code that moves within `a` up to `b` in what plays. */
export interface Move extends Tiles {
    /** What plays from then on. */
    readonly playing: string;
    readonly a: number;
    readonly b: number;
    /** What others hold on either side of it. */
    readonly left: readonly Change[];
    readonly right: readonly Change[];
    /** Edits that are remembered, in the code that they are to. */
    readonly carried: readonly Tiles[];
}

const trimStart = (text: string) => text.replace(/^[ \t\r\n,]+/, '');
const trimEnd = (text: string) => text.replace(/[ \t\r\n,]+$/, '');

/** Code that nobody holds, or that `owner` made something else. */
type Part = readonly [was: string, made?: string, owner?: string];

function partsOf(playing: string, { cs, from, to }: Tile): readonly Part[] {
    const parts: Part[] = [];
    let at = from;
    for (const change of cs) {
        parts.push(
            [playing.slice(at, change.from)],
            [playing.slice(change.from, change.to), change.text, change.owner],
        );
        at = change.to;
    }
    return [...parts, [playing.slice(at, to)] as const].filter(
        (part) => part.length > 1 || part[0] !== '',
    );
}

/**
 * `parts` without what `trim` takes off the first of them, nor those before it
 * that are then nothing.
 */
function trimmed(
    parts: readonly Part[],
    trim: (text: string) => string,
): readonly Part[] {
    for (const [i, [was, made, owner]] of parts.entries()) {
        const code = trim(was);
        const next = made === undefined ? undefined : trim(made);
        if (code !== '' || (next ?? '') !== '') {
            const part: Part =
                next === undefined ? [code] : [code, next, owner];
            return [part, ...parts.slice(i + 1)];
        }
    }
    return [];
}

/** What a tile is and who made what of it, but for commas and space around it. */
export function thingOf(playing: string, tile: Tile): string | null {
    const parts = trimmed(partsOf(playing, tile), trimStart);
    const thing = trimmed(parts.toReversed(), trimEnd);
    return thing.length > 0 ? JSON.stringify(thing) : null;
}

/** What each tile is, without those that are only commas and space, in no order. */
const thingsIn = (playing: string, tiles: readonly Tile[]): string =>
    tiles
        .map((tile) => thingOf(playing, tile))
        .filter((thing) => thing !== null)
        .sort()
        .join('\n');

/** Whether tiles cover a text from `at` up to `end`, one after the other. */
function covers(tiles: readonly Tile[], at: number, end: number): boolean {
    let last = at;
    for (const { cs, from, to } of tiles) {
        if (from !== last || !fits(cs, from, to)) {
            return false;
        }
        last = to;
    }
    return last === end;
}

const changesIn = (tiles: readonly Tile[]): readonly Change[] =>
    tiles.flatMap(({ cs }) => cs);

/** Every set of some of the owners of `cs`. */
export function readersOf(
    cs: readonly Change[],
): readonly ReadonlySet<string>[] {
    let sets: ReadonlySet<string>[] = [new Set()];
    for (const owner of new Set(cs.map((change) => change.owner))) {
        sets = sets.flatMap((set) => [set, new Set([...set, owner])]);
    }
    return sets;
}

/** What a tile reads as with the changes of those in `who`. */
export const textFor = (
    playing: string,
    { cs, from, to }: Tile,
    who: ReadonlySet<string>,
): string =>
    read(
        playing,
        cs.filter(({ owner }) => who.has(owner)),
        from,
        to,
    );

/** Whether a tile is options, or no code, with whoever's changes to it. */
export const isSound = (playing: string, tile: Tile): boolean =>
    readersOf(tile.cs).every((who) => areOptions(textFor(playing, tile, who)));

const endOf = (playing: string, move: Move): number =>
    move.b + move.playing.length - playing.length;

/** Whether they are the same tiles in another order, and are options to anyone. */
export function areMoved(
    playing: string,
    move: Move,
    { now, was }: Tiles,
): boolean {
    const end = endOf(playing, move);
    return (
        covers(was, move.a, move.b) &&
        covers(now, move.a, end) &&
        thingsIn(playing, was) === thingsIn(move.playing, now) &&
        was.every((tile) => isSound(playing, tile)) &&
        now.every((tile) => isSound(move.playing, tile))
    );
}

/** Whether only what is from `a` up to `b` moves, and what plays is apart still. */
function isMove(playing: string, move: Move): boolean {
    const { a, b, left, now, playing: next, right, was } = move;
    const end = endOf(playing, move);
    if (
        !(a <= b && b <= playing.length && a <= end && end <= next.length) ||
        next.slice(0, a) !== playing.slice(0, a) ||
        next.slice(end) !== playing.slice(b) ||
        !fits(left, 0, a) ||
        !fits(right, b, playing.length) ||
        !areMoved(playing, move, move)
    ) {
        return false;
    }
    const textsOf = (text: string, tiles: readonly Tile[]) =>
        tiles.map(({ from, to }) => text.slice(from, to));
    const [before, after] = [textsOf(playing, was), textsOf(next, now)];
    const rest = playing.slice(b);
    return (
        isBefore(playing.slice(0, a)) &&
        isAfter(rest) &&
        areApart(before) &&
        areApart(after) &&
        areEven(after, rest) &&
        isOpenTo(playing, move)
    );
}

/**
 * Whether options can be where they are in each one's update, or it is broken
 * before them.
 */
function isOpenTo(playing: string, { a, b, left, right }: Move): boolean {
    const owners = new Set([...left, ...right].map(({ owner }) => owner));
    return [...owners].every((owner) => {
        const [before, after] = [left, right].map((cs) =>
            cs.filter((change) => change.owner === owner),
        );
        const start = read(playing, before, 0, a);
        return (
            isBroken(start) ||
            (isBefore(start) &&
                isAfter(read(playing, after, b, playing.length)))
        );
    });
}

const without = (cs: readonly Change[], change: Change): readonly Change[] => {
    const i = cs.findIndex((each) => isSame(each, change));
    return i < 0 ? cs : cs.toSpliced(i, 1);
};

/**
 * What is left of `taken` once some of it is in `held` between `cs`, each once
 * and in what moves. Null if anything else is, or one of `cs` is not.
 */
function stillTaken(
    cs: readonly Change[],
    held: readonly Change[],
    taken: readonly Change[],
    author: string,
    { a, b }: Move,
): readonly Change[] | null {
    let k = 0;
    let still = taken;
    for (const change of held) {
        if (k < cs.length && isSame(cs[k], change)) {
            k++;
            continue;
        }
        const isGiven =
            change.owner !== author &&
            a <= change.from &&
            change.to <= b &&
            has(still, change);
        if (!isGiven) {
            return null;
        }
        still = without(still, change);
    }
    return k === cs.length ? still : null;
}

/**
 * `author` moved code past other code, where the order is no matter, which is no
 * edit: it moves in what plays too. `told` is what is held from then on. Null
 * unless the text is the same, what plays is the same options in another order,
 * others hold the same of each, and the author's own code is as they left it. What
 * is remembered in what moved is forgotten, but for what `move` carries.
 */
export function reorder(
    state: State,
    author: string,
    move: Move,
    told: readonly Change[],
): State | null {
    const { changes, playing, taken } = state;
    const { a, b, left, now, playing: next, right, was } = move;
    const shift = next.length - playing.length;
    const isTheirs = ({ owner }: Change) => owner !== author;
    const theirs = changes.filter(isTheirs);
    const held = [...left, ...changesIn(was), ...right];
    const holds = [
        ...left,
        ...changesIn(now),
        ...right.map((change) => moved(change, shift)),
    ];
    const still = stillTaken(theirs, held, taken, author, move);
    const isReordered =
        still !== null &&
        isMove(playing, move) &&
        fits(told, 0, next.length) &&
        read(next, told, 0, next.length) === textOf(state) &&
        areSame(told.filter(isTheirs), holds) &&
        isAuthorsSame(
            state,
            { changes: told, playing: next, taken },
            author,
            held,
        ) &&
        move.carried.every((each) => areMoved(playing, move, each));
    if (!isReordered) {
        return null;
    }
    const isInside = ({ from, to }: Change) => a <= to && from <= b;
    let rest = still;
    for (const change of move.carried.flatMap((each) => changesIn(each.was))) {
        if (!isInside(change) || !has(rest, change)) {
            return null;
        }
        rest = without(rest, change);
    }
    const kept =
        next === playing
            ? rest
            : rest
                  .filter((change) => !isInside(change))
                  .map((change) =>
                      change.from > b ? moved(change, shift) : change,
                  );
    return {
        changes: told,
        playing: next,
        taken: [
            ...kept,
            ...move.carried.flatMap((each) => changesIn(each.now)),
        ],
    };
}

const areSame = (some: readonly Change[], others: readonly Change[]) =>
    some.length === others.length &&
    some.every((change, i) => isSame(change, others[i]));
