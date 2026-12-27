import type { PatchSlotNode, SourceEdit, SourceSpan } from '@shoreline/lang';
import {
    type Change,
    growth,
    isUnasked,
    NOBODY,
    type State,
    textOf,
    updateOf,
} from './changes';
import {
    boundIn,
    type Fault,
    faultsIn,
    idAt,
    type Named,
    othersIn,
} from './faults';
import { lostTo, type Move, movesOf, withHalves } from './halves';
import { goneFrom, type Tracked } from './items';
import { bracesAround, checked } from './marks';
import { type Patch, readPatch } from './patches';
import { type Place, placesOf } from './places';
import { straysIn } from './straying';

/** Someone else's edit that an update makes no sense without. */
export interface Need {
    readonly author: string;
    /** The statement it is on, by its name or as it starts. */
    readonly what: string;
}

export interface Update {
    /** What the update plays with what it needs, or null if it cannot. */
    readonly source: string | null;
    /** The commas in it, as edits to what it plays without them. */
    readonly commas: readonly SourceEdit[];
    /** What stops it, in code it plays, in the order of the text. */
    readonly problems: readonly {
        readonly author: string;
        /** The 1-based line it is on, in the text everyone sees. */
        readonly line: number;
        /** The name that nothing declares any more, or null. */
        readonly name: string | null;
    }[];
    readonly needs: readonly Need[];
    /** The changes it plays, those it needs too and those that go unasked. */
    readonly plays: ReadonlySet<Change>;
    /** Those of them that its sender has to agree to. */
    readonly asked: ReadonlySet<Change>;
}

/**
 * What plays when `author` updates: what is playing with all of their changes
 * made to it, and nobody else's but those it makes no sense without. It is
 * refused whole if that does not parse. Changes it does not need never matter to
 * it.
 */
export function compose(state: Tracked, author: string): Update {
    const plays = new Set(
        state.changes.filter(({ owner }) => owner === author),
    );
    const asked = new Set<Change>();
    const needs = new Map<string, Need>();
    const moves = movesOf(state);
    const bring = (change: Change, need = needOf(state, change)) => {
        plays.add(change);
        if (!isUnasked(state, change)) {
            asked.add(change);
            needs.set(JSON.stringify(need), need);
        }
    };
    const mended = () => {
        withHalves(moves, plays).forEach((change) => {
            if (!plays.has(change)) {
                bring(change);
            }
        });
        bracesAround(state, plays).forEach((change) => bring(change));
        return checked(state, plays);
    };
    lostTo(state, author)
        .filter((change) => !plays.has(change))
        .forEach((change) => bring(change));
    let update = mended();
    while (update.without.length > 0) {
        const { faults, without } = update;
        const found =
            neededFor(state, plays, without, [NOBODY]) ??
            neededFor(state, plays, faults, othersIn(state));
        if (!found) {
            break;
        }
        found.forEach((need, change) => bring(change, need));
        update = mended();
    }
    if (update.faults.length === 0) {
        const holders = holdersOf(state, plays, moves);
        holders.forEach((change) => bring(change));
        update = holders.length > 0 ? mended() : update;
    }
    const { edits, faults, source } = update;
    const problems = faults.map(({ name, span }) => ({
        author: ownerAt(state, plays, span, author) ?? author,
        line: lineOf(state, plays, span.start),
        name,
    }));
    return {
        asked,
        commas: edits,
        needs: [...needs.values()],
        plays,
        problems: problems.sort((a, b) => a.line - b.line),
        source: faults.length > 0 ? null : source,
    };
}

/**
 * Others' changes that keep what `plays` in the statement it was written in.
 * Without them, some of it would be in the one beside that, or in a comment.
 */
function holdersOf(
    state: Tracked,
    plays: ReadonlySet<Change>,
    moves: readonly Move[],
): Change[] {
    let picked = plays;
    let left = straysIn(state, plays);
    const isBetterWith = (change: Change) => {
        const more = withHalves(moves, [...picked, change]);
        const rest = straysIn(state, more);
        if (rest >= left || checked(state, more).faults.length > 0) {
            return false;
        }
        [picked, left] = [more, rest];
        return true;
    };
    let isBetter = true;
    while (isBetter) {
        isBetter =
            left > 0 &&
            state.changes.some(
                (each) =>
                    each.owner !== NOBODY &&
                    !picked.has(each) &&
                    isBetterWith(each),
            );
    }
    return [...picked].filter((change) => !plays.has(change));
}

/** What someone else's change is, to whoever is asked about it. */
function needOf(state: State, change: Change): Need {
    const { from, owner, text, to } = change;
    const place = placesOf(state.changes).find(
        (each) => each.change === change,
    );
    const was = { end: to, start: from };
    const live = readPatch(textOf(state));
    const code = text.trim() || state.playing.slice(from, to).trim();
    const slot =
        goneFrom(state).find(
            (each) => each.change === change && each.item.kind === 'statement',
        )?.item.slot ??
        slotAt(live, place ?? was) ??
        slotAt(readPatch(state.playing), was) ??
        // The mark of a comment says less than what is or was in it.
        (code === '//'
            ? [read(state, new Set([change])), readPatch(state.playing)]
                  .flatMap(({ tree }) => tree.slots)
                  .find(({ span }) => span.start === from)
            : undefined);
    return { author: owner, what: slot ? nameOf(slot) : startOf(code) };
}

/** The first statement that has any of its code in a stretch of the text. */
const slotAt = ({ tree }: Patch, { end, start }: SourceSpan) =>
    tree.slots.find(({ span }) => span.start < end && start < span.end);

const nameOf = ({ name, sourceText }: PatchSlotNode): string =>
    name ?? startOf(sourceText);

const startOf = (code: string): string => code.split('\n')[0].slice(0, 40);

const read = (state: State, plays: ReadonlySet<Change>): Patch =>
    readPatch(updateOf(state, (change) => plays.has(change)));

/** Changes of one of `owners` that put right what `plays` alone leaves wrong. */
function neededFor(
    state: State,
    plays: ReadonlySet<Change>,
    faults: readonly Fault[],
    owners: readonly string[],
): ReadonlyMap<Change, Need> | null {
    for (const owner of owners) {
        const theirs = state.changes.filter(
            (change) => change.owner === owner && !plays.has(change),
        );
        if (theirs.length === 0) {
            continue;
        }
        const both = new Set([...plays, ...theirs]);
        const places = placesIn(state, both).filter(
            ({ change }) => !plays.has(change),
        );
        const needed = new Map<Change, Need>();
        for (const { span, what } of helpIn(state, plays, faults, both)) {
            const beside = places.filter((place) => touches(place, span));
            // Code that is gone needs only what deletes it.
            const deletes = beside.filter(
                ({ change: { from, to } }) =>
                    span.start === span.end && from < to,
            );
            const inside = deletes.length > 0 ? deletes : beside;
            for (const { change } of inside) {
                // What it deletes is not in the statement that is left.
                needed.set(
                    change,
                    what === null || change.text === ''
                        ? needOf(state, change)
                        : { author: owner, what },
                );
            }
        }
        if (needed.size > 0) {
            return needed;
        }
    }
    return null;
}

/** Some code that puts a fault right, and the name of the statement it is in. */
interface Help {
    readonly span: SourceSpan;
    readonly what: string | null;
}

/** Where, with someone else's changes made too, is what puts faults right. */
function helpIn(
    state: State,
    plays: ReadonlySet<Change>,
    faults: readonly Fault[],
    both: ReadonlySet<Change>,
): Help[] {
    const patch = read(state, both);
    const left = faultsIn(state, patch);
    const news = placesIn(state, both).filter(
        ({ change }) => !plays.has(change),
    );
    const statementAt = (at: SourceSpan): Help[] => {
        // What does not parse goes on to the statement after it.
        const code = patch.source.slice(at.start, at.end).trimEnd();
        const end = at.start + code.length;
        const slot = patch.tree.slots.find(
            ({ span }) => span.start <= at.start && end <= span.end,
        );
        return [{ span: slot?.span ?? at, what: slot ? nameOf(slot) : null }];
    };
    return faults.flatMap(({ name, span, twin }) => {
        const at = moveTo(state, plays, both, span);
        if (name !== null) {
            // What `:=` names is known only in its own statement.
            const isKnown = (bound: Named) =>
                bound.name === name &&
                idAt(patch, bound.span) === idAt(patch, at);
            const declaring =
                patch.tree.slots.find(({ declaredNames }) =>
                    declaredNames.includes(name),
                ) ?? boundIn(patch).find(isKnown);
            if (declaring) {
                return statementAt(declaring.span);
            }
        }
        if (left.some((each) => each.name === name && touches(each.span, at))) {
            return [];
        }
        if (!twin) {
            return statementAt(at);
        }
        // Either of the two can be the one that is not there with theirs.
        const theirs = [moveTo(state, plays, both, twin.span), at].find((one) =>
            news.some((place) => touches(place, one)),
        );
        return theirs ? [{ span: theirs, what: nameOf(twin) }] : [];
    });
}

const touches = (a: SourceSpan, b: SourceSpan) =>
    a.start <= b.end && b.start <= a.end;

/** Where each of `plays` is in the text with them made. */
const placesIn = ({ changes }: State, plays: ReadonlySet<Change>): Place[] =>
    placesOf(changes.filter((change) => plays.has(change)));

/** Where a place in the text with `from` made is with `to` made. */
function placeIn(
    { changes }: State,
    from: ReadonlySet<Change>,
    to: ReadonlySet<Change>,
    at: number,
): number {
    let shiftFrom = 0;
    let shiftTo = 0;
    for (const change of changes) {
        const start = change.from + shiftFrom;
        if (from.has(change)) {
            if (at < start) {
                break;
            }
            if (at <= start + change.text.length) {
                const isIn = to.has(change);
                return change.from + shiftTo + (isIn ? at - start : 0);
            }
            shiftFrom += growth([change]);
        } else if (at <= start) {
            break;
        } else if (to.has(change) && at < start + change.to - change.from) {
            return change.from + shiftTo;
        }
        if (to.has(change)) {
            shiftTo += growth([change]);
        }
    }
    return at - shiftFrom + shiftTo;
}

const moveTo = (
    state: State,
    from: ReadonlySet<Change>,
    to: ReadonlySet<Change>,
    { end, start }: SourceSpan,
): SourceSpan => ({
    end: placeIn(state, from, to, end),
    start: placeIn(state, from, to, start),
});

function lineOf(state: State, plays: ReadonlySet<Change>, at: number): number {
    const place = placeIn(state, plays, new Set(state.changes), at);
    return textOf(state).slice(0, place).split('\n').length;
}

/** Whose change of those that play is at a fault. */
function ownerAt(
    state: State,
    plays: ReadonlySet<Change>,
    span: SourceSpan,
    author: string,
): string | null {
    const near = placesIn(state, plays).filter(
        ({ change, ...place }) =>
            touches(place, span) &&
            // The marks that others typed are not what is wrong.
            (change.owner === author || !isUnasked(state, change)),
    );
    // Code in it before code deleted beside it.
    const at = near.findLast(({ end, start }) => start < end) ?? near.at(-1);
    return at?.change.owner ?? null;
}
