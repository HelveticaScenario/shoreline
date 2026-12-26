import {
    buildScopes,
    type PatchSlotNode,
    type SourceSpan,
    walkAst,
} from '@shoreline/lang';
import {
    type Change,
    growth,
    NOBODY,
    type State,
    textOf,
    updateOf,
} from './changes';
import { type Patch, readPatch } from './patches';
import { type Place, placesOf } from './places';
import { otherHalves } from './renaming';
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
    /** What stops it, in code it plays, in the order of the text. */
    readonly problems: readonly {
        readonly author: string;
        /** The 1-based line it is on, in the text everyone sees. */
        readonly line: number;
        /** The name that nothing declares any more, or null. */
        readonly name: string | null;
    }[];
    readonly needs: readonly Need[];
    /** The changes it plays, those it needs too and those that are nobody's. */
    readonly plays: ReadonlySet<Change>;
}

interface Fault {
    readonly name: string | null;
    readonly span: SourceSpan;
}

/**
 * What plays when `author` updates: what is playing with all of their changes
 * made to it, and nobody else's but those it makes no sense without. It is
 * refused whole if that does not parse. Changes it does not need never matter to
 * it.
 */
export function compose(state: State, author: string): Update {
    const plays = new Set(
        state.changes.filter(({ owner }) => owner === author),
    );
    const needs = new Map<string, Need>();
    const bring = (change: Change, need = needOf(state, change)) => {
        plays.add(change);
        // What is nobody's, as layout is, is no one's to be asked about.
        if (change.owner !== NOBODY) {
            needs.set(JSON.stringify(need), need);
        }
    };
    otherHalves(state, plays).forEach((change) => bring(change));
    let faults = plays.size > 0 ? faultsOf(state, plays) : [];
    while (faults.length > 0) {
        const found = neededFor(state, plays, faults);
        if (!found) {
            break;
        }
        found.forEach((need, change) => bring(change, need));
        faults = faultsOf(state, plays);
    }
    if (faults.length === 0) {
        holdersOf(state, plays).forEach((change) => bring(change));
    }
    const problems = faults.map(({ name, span }) => ({
        author: ownerAt(state, plays, span) ?? author,
        line: lineOf(state, plays, span.start),
        name,
    }));
    return {
        needs: [...needs.values()],
        plays,
        problems: problems.sort((a, b) => a.line - b.line),
        source: faults.length > 0 ? null : read(state, plays).source,
    };
}

/**
 * Others' changes that keep what `plays` in the statement it was written in.
 * Without them, some of it would be in the one beside that.
 */
function holdersOf(state: State, plays: ReadonlySet<Change>): Change[] {
    const picked = new Set(plays);
    const strays = () => straysIn(state, (change) => picked.has(change));
    const holders: Change[] = [];
    let left = strays();
    const isBetterWith = (change: Change) => {
        picked.add(change);
        const rest = strays();
        if (rest < left && read(state, picked).broken.length === 0) {
            left = rest;
            return true;
        }
        picked.delete(change);
        return false;
    };
    let holder: Change | undefined;
    do {
        holder =
            left > 0
                ? state.changes.find(
                      (each) =>
                          each.owner !== NOBODY &&
                          !picked.has(each) &&
                          isBetterWith(each),
                  )
                : undefined;
        holders.push(...(holder ? [holder] : []));
    } while (holder);
    return holders;
}

/** What someone else's change is, to whoever is asked about it. */
function needOf(state: State, change: Change): Need {
    const { from, owner, text, to } = change;
    const place = placesOf(state.changes).find(
        (each) => each.change === change,
    );
    const was = { end: to, start: from };
    const slot =
        slotAt(readPatch(textOf(state)), place ?? was) ??
        slotAt(readPatch(state.playing), was);
    const code = text.trim() || state.playing.slice(from, to).trim();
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

/**
 * What cannot play: text that does not parse, names nothing declares, and what
 * is left of the entries of an array without the one before them.
 */
function faultsOf(state: State, plays: ReadonlySet<Change>): Fault[] {
    const patch = read(state, plays);
    if (patch.broken.length > 0) {
        return patch.broken.map((span) => ({ name: null, span }));
    }
    const known = new Set(
        [
            state.playing,
            textOf(state),
            ...ownersOf(state).map((each) =>
                updateOf(state, ({ owner }) => owner === each),
            ),
        ].flatMap((text) => declaredIn(readPatch(text))),
    );
    const { byId } = readPatch(state.playing).tree;
    const isWhole = holesIn(readPatch(textOf(state))).length === 0;
    return [
        ...(isWhole ? holesIn(patch) : []).map((span) => ({
            name: null,
            span,
        })),
        ...unknownIn(patch).filter(({ name }) => known.has(name)),
        // Two statements of one name, where only one of them plays.
        ...patch.tree.slots.flatMap(({ id, name, span }) =>
            name !== null && id.includes('#') && !byId.has(id)
                ? [{ name: null, span }]
                : [],
        ),
    ];
}

/** Everyone who holds a change, after nobody if some are nobody's. */
const ownersOf = ({ changes }: State) =>
    [...new Set(changes.map(({ owner }) => owner))].sort(
        (a, b) => Number(b === NOBODY) - Number(a === NOBODY),
    );

const declaredIn = ({ tree }: Patch) =>
    tree.slots.flatMap(({ declaredNames }) => declaredNames);

/** Names there is always something behind, whoever else declares one. */
const isBuiltIn = (name: string) => name.startsWith('$') || name in globalThis;

/** The names used that nothing in the patch declares. */
function unknownIn({ tree }: Patch): { name: string; span: SourceSpan }[] {
    const { program } = tree.parsed;
    const scopes = buildScopes(program);
    const found: { name: string; span: SourceSpan }[] = [];
    walkAst(program, (node) => {
        if (
            node.type === 'Identifier' &&
            scopes.meaningOf(node) !== null &&
            !isBuiltIn(node.name) &&
            !scopes.resolve(node)
        ) {
            found.push({ name: node.name, span: node });
        }
    });
    return found;
}

/** Where an array has a comma with no entry before it. */
function holesIn({ tree }: Patch): SourceSpan[] {
    const found: SourceSpan[] = [];
    walkAst(tree.parsed.program, (node) => {
        if (node.type === 'ArrayExpression') {
            let at = node.start + 1;
            for (const entry of node.elements) {
                if (!entry) {
                    found.push({ end: at, start: at });
                }
                at = entry?.end ?? at;
            }
        }
    });
    return found;
}

/** Someone else's changes that put right what `plays` alone leaves wrong. */
function neededFor(
    state: State,
    plays: ReadonlySet<Change>,
    faults: readonly Fault[],
): ReadonlyMap<Change, Need> | null {
    for (const owner of ownersOf(state)) {
        const theirs = state.changes.filter(
            (change) => change.owner === owner && !plays.has(change),
        );
        if (theirs.length === 0) {
            continue;
        }
        const both = new Set([...plays, ...theirs]);
        const patch = read(state, both);
        const places = placesIn(state, both).filter(
            ({ change }) => !plays.has(change),
        );
        const needed = new Map<Change, Need>();
        for (const span of helpIn(state, plays, faults, patch, both)) {
            const slot = patch.tree.slots.find(
                (each) =>
                    each.span.start <= span.start && span.end <= each.span.end,
            );
            const inside = places.filter((place) =>
                touches(place, slot?.span ?? span),
            );
            for (const { change } of inside) {
                needed.set(change, {
                    author: owner,
                    what: slot ? nameOf(slot) : '',
                });
            }
        }
        if (needed.size > 0) {
            return needed;
        }
    }
    return null;
}

/** Where, with someone else's changes made too, is what puts faults right. */
function helpIn(
    state: State,
    plays: ReadonlySet<Change>,
    faults: readonly Fault[],
    patch: Patch,
    both: ReadonlySet<Change>,
): SourceSpan[] {
    const unknown = new Set(unknownIn(patch).map(({ name }) => name));
    return faults.flatMap(({ name, span }) => {
        if (name !== null) {
            const declaring = patch.tree.slots.find(({ declaredNames }) =>
                declaredNames.includes(name),
            );
            if (declaring) {
                return [declaring.span];
            }
            if (unknown.has(name)) {
                return [];
            }
        }
        // Their change here is what takes the fault away.
        const at = moveTo(state, plays, both, span);
        const isRight = !patch.broken.some((each) => touches(each, at));
        return isRight ? [at] : [];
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
): string | null {
    const near = placesIn(state, plays).filter((place) => touches(place, span));
    // Code in it before code deleted beside it.
    const at = near.findLast(({ end, start }) => start < end) ?? near.at(-1);
    return at?.change.owner ?? null;
}
