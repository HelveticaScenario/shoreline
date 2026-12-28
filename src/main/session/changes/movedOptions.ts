import { entriesByName } from '@shoreline/lang';
import type { Written } from './backlog';
import {
    type Change,
    codeOf,
    edit,
    growth,
    has,
    isSame,
    read,
    rediffTaken,
    type State,
} from './changes';
import { giveBack } from './giveBack';
import { readPatch } from './patches';
import { areMoved, type Move, reorder, thingOf, type Tiles } from './reorder';
import { asRemembered, placeOf } from './remembering';
import { type Inside, insideOf, type OptionsIn, tilesOf } from './tiling';

/**
 * The state that `state`, which an edit to `before` left, becomes by moving
 * options as `told` has them, if that is no edit. Null if it is one.
 */
export function movedTo(
    before: State,
    state: State,
    told: State,
    written: Written,
    optionsIn: OptionsIn,
): State | null {
    const was = insideOf(state.playing, optionsIn);
    const now = insideOf(told.playing, optionsIn);
    if (!was || !now) {
        return null;
    }
    const { author } = written;
    const movedAs = (as: State) =>
        reorderedAs(state, author, as, was, now) ??
        (state.playing === as.playing
            ? giveBack(state, author, as.changes)
            : putBack(before, as, written, was, now));
    const remembered = asRemembered(state, author, told, was, now);
    return movedAs(remembered) ?? (remembered === told ? null : movedAs(told));
}

/** The move of what others hold in `state` to where they hold it in `told`. */
function reorderedAs(
    state: State,
    author: string,
    told: State,
    was: Inside,
    now: Inside,
): State | null {
    const { changes } = state;
    const isTheirs = ({ owner }: Change) => owner !== author;
    const theirs = told.changes.filter(isTheirs);
    const ends = tilesOf(now, theirs);
    if (!ends) {
        return null;
    }
    const things = ends.tiles
        .map((tile) => thingOf(now.source, tile))
        .filter((thing) => thing !== null);
    const given = heldFor(
        state,
        changes.filter(isTheirs),
        things,
        ends.tiles.flatMap(({ cs }) => cs.map(editIn(now.source))),
        remembersOf(state, author, theirs),
        was,
    );
    const starts = given && tilesOf(was, given.held);
    if (!starts) {
        return null;
    }
    if (
        was.source !== now.source &&
        isOrderHeard([was, given.held], [now, theirs])
    ) {
        return null;
    }
    const move: Move = {
        a: was.from,
        b: was.to,
        carried: [],
        left: starts.left,
        now: ends.tiles,
        playing: now.source,
        right: starts.right,
        was: starts.tiles,
    };
    const places = told.taken.filter((change) => !has(state.taken, change));
    const carried = given.taken
        .filter((change) => !has(given.held, change))
        .flatMap((change) => {
            const k = places.findIndex(
                ({ owner, text }) =>
                    owner === change.owner && text === change.text,
            );
            const [place] = k < 0 ? [] : places.splice(k, 1);
            return carriedIn(move, was, now, change, place);
        });
    return reorder(
        rediffTaken(state, given.taken),
        author,
        { ...move, carried },
        told.changes,
    );
}

type Holding = readonly [inside: Inside, held: readonly Change[]];

/**
 * Whether what plays, or an update of anyone who holds something, has two options
 * of one name, and another of them is last and so plays.
 */
function isOrderHeard(was: Holding, now: Holding): boolean {
    const owners = [...was[1], ...now[1]].map(({ owner }) => owner);
    return [undefined, ...new Set(owners)].some((who) => {
        const [before, after] = [was, now].map((each) => lastsIn(each, who));
        return before !== after;
    });
}

/** Which option of each name plays in an update of `who`, where some name is there twice. */
function lastsIn([inside, held]: Holding, who: string | undefined): string {
    const { from, optionsIn, source: playing } = inside;
    const own = held.filter(({ owner }) => owner === who);
    const source = read(playing, own, 0, playing.length);
    const before = own.filter((change) => change.to < from);
    const options = optionsIn(source, from - 1 + growth(before));
    if (!options) {
        return readPatch(source).broken.length > 0 ? '' : 'none';
    }
    const lasts = [...entriesByName(options)];
    return options.properties.length === lasts.length
        ? ''
        : lasts
              .map(
                  ([
                      name,
                      {
                          value: { end, start },
                      },
                  ]) => JSON.stringify([name, source.slice(start, end)]),
              )
              .sort()
              .join();
}

/** What is remembered, and each other way to tell it that `theirs` has it in. */
interface Remembered {
    readonly change: Change;
    readonly told: Change;
}

function remembersOf(
    state: State,
    author: string,
    theirs: readonly Change[],
): readonly Remembered[] {
    return state.taken
        .filter(({ owner }) => owner !== author)
        .toReversed()
        .flatMap((change) => [
            { change, told: change },
            ...theirs
                .filter(
                    ({ owner, text }) =>
                        owner === change.owner &&
                        text !== change.text &&
                        codeOf(text) === codeOf(change.text),
                )
                .map(({ text }) => ({ change, told: { ...change, text } })),
        ])
        .filter(
            ({ change, told }) =>
                change === told ||
                has(
                    rediffTaken({ ...state, taken: [change] }, [told]).taken,
                    told,
                ),
        );
}

/** What a change makes of which code, and whose it is, wherever that is. */
const editIn =
    (source: string) =>
    ({ from, owner, text, to }: Change): string =>
        JSON.stringify([source.slice(from, to), text, owner]);

/**
 * `held` with what is remembered that makes its tiles `things`. Where no edit makes
 * one more of those, one of `edits` is a part of it.
 */
function heldFor(
    { taken }: State,
    held: readonly Change[],
    things: readonly string[],
    edits: readonly string[],
    remembered: readonly Remembered[],
    was: Inside,
): { held: readonly Change[]; taken: readonly Change[] } | null {
    const lackOf = (cs: readonly Change[]): number => {
        const cut = tilesOf(was, cs);
        if (!cut) {
            return Infinity;
        }
        const left = [...things];
        let more = 0;
        for (const tile of cut.tiles) {
            const thing = thingOf(was.source, tile);
            const i = thing === null ? -1 : left.indexOf(thing);
            if (i >= 0) {
                left.splice(i, 1);
            } else if (thing !== null) {
                more++;
            }
        }
        return left.length + more;
    };
    let now = { held, lack: lackOf(held), taken };
    const isPart = (change: Change) => {
        const made = editIn(was.source)(change);
        const count = (all: readonly string[]) =>
            all.filter((each) => each === made).length;
        return count(now.held.map(editIn(was.source))) < count(edits);
    };
    const next = () => {
        let part: typeof now | null = null;
        for (const { change, told } of remembered) {
            if (!has(now.taken, change)) {
                continue;
            }
            for (let i = 0; i <= now.held.length; i++) {
                const [prior, after] = [now.held.at(i - 1), now.held.at(i)];
                if (
                    (i > 0 && prior && prior.to > told.from) ||
                    (after && told.to > after.from)
                ) {
                    continue;
                }
                const more = now.held.toSpliced(i, 0, told);
                const lack = lackOf(more);
                const isNearer = lack < now.lack;
                if (isNearer || (!part && lack < Infinity && isPart(told))) {
                    const k = now.taken.findIndex((each) =>
                        isSame(each, change),
                    );
                    const made = {
                        held: more,
                        lack,
                        taken: now.taken.with(k, told),
                    };
                    if (isNearer) {
                        return made;
                    }
                    part = made;
                }
            }
        }
        return part;
    };
    while (now.lack > 0) {
        const more = next();
        if (!more) {
            return null;
        }
        now = more;
    }
    return now;
}

/** What is remembered in the code that moved, where that went or at `other`. */
function carriedIn(
    move: Move,
    was: Inside,
    now: Inside,
    change: Change,
    other: Change | undefined,
): readonly Tiles[] {
    const place =
        was.source === now.source ? undefined : placeOf(was, now, change);
    for (const to of [place, other]) {
        const [starts, ends] = to
            ? [tilesOf(was, [change]), tilesOf(now, [to])]
            : [];
        const isIn =
            starts &&
            ends &&
            [starts, ends].every(
                ({ left, right }) => left.length + right.length === 0,
            );
        const tiles = isIn && { now: ends.tiles, was: starts.tiles };
        if (tiles && areMoved(was.source, move, tiles)) {
            return [tiles];
        }
    }
    return [];
}

/**
 * Someone took out what `written` puts back in another place. What plays moves
 * first, and what they took out with it, so that the edit is where they did.
 */
function putBack(
    before: State,
    told: State,
    written: Written,
    was: Inside,
    now: Inside,
): State | null {
    const { author } = written;
    const isInside = ({ from, to }: Change) => was.from <= to && from <= was.to;
    const shift = now.to - was.to;
    const changes = before.changes
        .map((change) =>
            isInside(change)
                ? placeOf(was, now, change)
                : change.from > was.to
                  ? {
                        ...change,
                        from: change.from + shift,
                        to: change.to + shift,
                    }
                  : change,
        )
        .filter((change) => change !== null)
        .sort((one, other) => one.from - other.from);
    const first = reorderedAs(
        before,
        HOLDS_NOTHING,
        { ...before, changes, playing: now.source },
        was,
        now,
    );
    if (!first) {
        return null;
    }
    const next = edit(first, written, author, PLAIN, () => told);
    return next.changes === told.changes ? next : null;
}

/** Who moves what others hold, and what `author` does, as they are. */
const HOLDS_NOTHING = '\0';

const PLAIN = {
    ceiling: (at: number) => at,
    floor: (at: number) => at,
    joins: () => true,
    precedes: () => false,
};
