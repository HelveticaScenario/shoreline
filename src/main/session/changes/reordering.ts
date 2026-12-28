import {
    entriesByName,
    type FacetParamResolver,
    optionsAround,
    orderedEntries,
    type SourceSpan,
} from '@shoreline/lang';
import type { Written } from './backlog';
import {
    type Change,
    commit,
    has,
    NOBODY,
    rebase,
    type State,
    textOf,
} from './changes';
import { type Patch, readPatch } from './patches';
import { commasFor } from './commas';
import { withMoves } from './moving';
import { type Place, placesOf } from './places';
import { settle } from './settle';
import { sharedAmong } from './sharing';

type Options = ReturnType<typeof optionsAround>[number];
type Property = NonNullable<
    ReturnType<ReturnType<typeof entriesByName>['get']>
>;

/**
 * `state`, which an edit to `before` left, with the entries that it moved in the
 * options of a call in that order in what plays too. A call plays the same in any
 * order, so moving an entry is nobody's edit, and what someone else changed in it
 * or added is theirs still. Where that has others' changes in the way, it is an
 * edit.
 */
export function reordered(
    before: State,
    state: State,
    written: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    if (!paramResolver) {
        return state;
    }
    // `{ sync, fm }` is what `fm: 1` starts as when it is typed.
    const isWhole = (options: Options, { broken }: Patch) =>
        !broken.some(
            ({ end, start: from }) =>
                from <= options.end && options.start <= end,
        ) &&
        options.properties.every(
            (each) => each.type === 'Property' && !each.shorthand,
        );
    const around = (source: string, at: number) => {
        const patch = readPatch(source);
        const { program } = patch.tree.parsed;
        return optionsAround(program, at, paramResolver).filter((each) =>
            isWhole(each, patch),
        );
    };
    const places = placesOf(state.changes);
    for (const seen of around(textOf(state), written.start)) {
        const { start: at } = seen;
        const prior = places.findLast((place) => place.start <= at);
        if (prior && at < prior.end) {
            continue;
        }
        const from = at - (prior?.end ?? 0) + (prior?.change.to ?? 0);
        const optionsIn = (source: string, where = from) =>
            around(source, where).find((each) => each.start === where);
        const made = { before, paramResolver, seen, state, written };
        const moved = orderedIn(made, optionsIn);
        if (moved) {
            const owners = new Set(moved.changes.map(({ owner }) => owner));
            owners.delete(NOBODY);
            const told = [...owners].reduce(
                (each, owner) => settle(each, owner, paramResolver),
                moved,
            );
            return { ...told, taken: takenIn(state, told) };
        }
    }
    return state;
}

/**
 * What is remembered of others' edits in `told`, with what `state` remembers that
 * they do not hold, which is where it was if the same plays.
 */
function takenIn(state: State, told: State): readonly Change[] {
    const { changes, playing, taken } = told;
    const isKept = (change: Change) =>
        !has(taken, change) &&
        !changes.some(
            ({ owner, text }) =>
                owner === change.owner &&
                entryIn(text) === entryIn(change.text),
        );
    return playing === state.playing
        ? [...taken, ...state.taken.filter(isKept)]
        : taken;
}

/** The options in a text at a place, by default where they are in what plays. */
type OptionsAt = (source: string, at?: number) => Options | undefined;

interface Move {
    readonly before: State;
    readonly state: State;
    /** The options in the text that everyone sees. */
    readonly seen: Options;
    readonly paramResolver: FacetParamResolver;
    /** The edit, in the text of `before`. */
    readonly written: Written;
}

function orderedIn(made: Move, optionsIn: OptionsAt): State | null {
    const { before, paramResolver, written } = made;
    const { author } = written;
    const { playing } = made.state;
    const was = optionsIn(playing);
    if (!was) {
        return null;
    }
    const olds = entriesByName(was);
    const isIn = ({ from, to }: Change) => was.start < from && to < was.end;
    const goneIn = ({ from, to }: Change) => codeIn(playing.slice(from, to));
    // Whether a change only adds code, and none of it in an entry that plays.
    const isBeside = (change: Change) =>
        isIn(change) &&
        goneIn(change) === 0 &&
        ![...olds.values()].some(
            ({ end, start }) => start < change.from && change.from < end,
        );
    // An entry with a new name is one that was added, with all the code in it.
    const added = [...entriesByName(made.seen)].flatMap(([name, entry]) =>
        olds.has(name) ? [] : [entry],
    );
    const isAdded = ({ change, start }: Place) => {
        const at = start + leadIn(change.text);
        return (
            isBeside(change) &&
            codeIn(change.text) > 0 &&
            added.some((entry) => entry.start <= at && at < entry.end)
        );
    };
    const state = withTheirs(made, added, isBeside, optionsIn);
    const other = state === made.state ? null : state;
    const own = new Set(
        placesOf(state.changes).flatMap((place) => {
            const { change } = place;
            const isOwn = change.owner === author && isIn(change);
            return isOwn && !isAdded(place) ? [change] : [];
        }),
    );
    if (![...own].some((change) => codeIn(change.text) + goneIn(change) > 0)) {
        return other;
    }
    // One that was taken out and put back is there as if nobody touched it.
    const more = state.changes
        .filter(isIn)
        .reduce((sum, each) => sum + codeIn(each.text) - goneIn(each), 0);
    const whole = commit(state, isIn);
    const all = more === 0 ? optionsIn(whole.playing) : undefined;
    if (
        all &&
        valuesIn(all, whole.playing) === valuesIn(was, playing) &&
        isSameRun([was, playing], [all, whole.playing])
    ) {
        return whole;
    }
    // What others deleted at the end of a value that is taken out goes with it.
    const isAlong = (change: Change) =>
        codeIn(change.text) === 0 &&
        goneIn(change) > 0 &&
        [...olds.values()].some(
            ({ start, value }) =>
                value.start <= change.from &&
                change.to <= value.end &&
                [...own].some(({ from, to }) => from <= start && start < to),
        );
    const lands = new Set(
        state.changes.filter((change) => own.has(change) || isAlong(change)),
    );
    const landed = commit(state, (change) => lands.has(change));
    const commas = commasFor(state, lands, landed.playing);
    const moved = withMoves(landed, commas, paramResolver);
    const is = optionsIn(moved.playing);
    if (!is) {
        return other;
    }
    const news = entriesByName(is);
    if ([...news.keys()].some((name) => !olds.has(name))) {
        return other;
    }
    const others = [...before.taken, ...before.changes].filter(
        (change) => change.owner !== author && isIn(change),
    );
    // Who else gave an entry all of the value that it was moved with.
    const holderOf = (name: string, value: string) =>
        others.findLast((change) => {
            const alone = { ...state, changes: [change] };
            const theirs = commit(alone, () => true).playing;
            const options = optionsIn(theirs);
            const entry = options && entriesByName(options).get(name);
            return entry && codeAt(theirs, entry.value) === value;
        })?.owner ??
        ownerIn(made, optionsIn, name, (each) => each.value, value) ??
        author;
    // The changes that the value of an entry was moved with, from where it starts.
    const heldIn = (
        name: string,
        { end, start }: SourceSpan,
        [text, given]: readonly [text: string, given: string],
    ): readonly Change[] => {
        const inValue = others
            .filter(({ from, to }) => start <= from && to <= end)
            .map((change) => ({
                ...change,
                from: change.from - start,
                to: change.to - start,
            }));
        const shared = sharedAmong({ given, text }, inValue, author);
        const holder = shared.some(({ owner }) => owner === author)
            ? holderOf(name, given)
            : author;
        return holder === author
            ? shared
            : [{ from: 0, owner: holder, text: given, to: text.length }];
    };
    const last = optionsIn(textOf(before), made.seen.start);
    const lasts = last && entriesByName(last);
    // They took it out, now or before, and it is there.
    const isPutBack = [...olds].some(
        ([name, { end, start }]) =>
            news.has(name) &&
            (isWithin(lasts?.get(name), made.written) ||
                [...before.changes, ...own].some(
                    ({ from, owner, to }) =>
                        owner === author && from <= start && end <= to,
                )),
    );
    const left = [...olds.keys()].filter((name) => news.has(name));
    if (!isPutBack && [...news.keys()].every((name, i) => name === left[i])) {
        return other;
    }
    // Each plays as it did, and what it was changed to is held by who did that. From
    // last to first, so what is changed right after a stretch stays after it.
    let held = moved;
    for (const [name, { value }] of [...news].toReversed()) {
        const old = olds.get(name)!.value;
        const text = codeAt(playing, old);
        const given = codeAt(moved.playing, value);
        for (const { change, end, start } of placesOf(
            text === given ? [] : heldIn(name, old, [text, given]),
        ).toReversed()) {
            const { from, owner, to } = change;
            const stretch = [value.start + start, value.start + end] as const;
            const code = text.slice(from, to);
            held = rebase(held, stretch, code, owner, () => true);
        }
    }
    const next = withGone(held, [was, playing], author, optionsIn);
    const now = next && optionsIn(next.playing);
    return now && isSameRun([was, playing], [now, next.playing]) ? next : other;
}

const isNone = () => false;

const isWithin = (one: SourceSpan | undefined, other: SourceSpan) =>
    one !== undefined && other.start <= one.start && one.end <= other.end;

const codeAt = (source: string, { end, start }: SourceSpan) =>
    source.slice(start, end);

/** An entry without the commas and the space around it. */
const entryIn = (text: string) => text.replace(/^[\s,]+|[\s,]+$/g, '');

/** How much space and how many commas a text starts with. */
const leadIn = (text: string): number => /^[\s,]*/.exec(text)![0].length;

const nameIn = (text: string): string | null =>
    /^(['"]?)([\w$]+)\1\s*:/.exec(entryIn(text))?.[2] ?? null;

/** Who wrote the entry `name` that was in the options, if it read as `code`. */
function ownerIn(
    { before, seen }: Move,
    optionsIn: OptionsAt,
    name: string,
    part: (entry: Property) => SourceSpan,
    code: string,
): string | undefined {
    const text = textOf(before);
    const options = optionsIn(text, seen.start);
    const entry = options && entriesByName(options).get(name);
    if (!entry || codeAt(text, part(entry)) !== code) {
        return undefined;
    }
    const { end, start } = part(entry);
    return placesOf(before.changes).find(
        (place) => place.start <= start && end <= place.end,
    )?.change.owner;
}

/**
 * The state of a move, with each entry of `added` that its author put in as
 * someone else had added it held by whoever that was.
 */
function withTheirs(
    made: Move,
    added: readonly Property[],
    isBeside: (change: Change) => boolean,
    optionsIn: OptionsAt,
): State {
    const {
        before,
        state,
        written: { author },
    } = made;
    const isStill = (change: Change) => has(state.changes, change);
    const theirs = [...before.taken, ...before.changes].filter(
        (change) =>
            change.owner !== author && isBeside(change) && !isStill(change),
    );
    const starts = new Set(added.map(({ start }) => start));
    return placesOf(state.changes).reduce((next, { change, start }, i) => {
        const { from, owner, text, to } = change;
        const name = nameIn(text);
        const isEntry = isBeside(change) && starts.has(start + leadIn(text));
        if (owner !== author || name === null || !isEntry) {
            return next;
        }
        const entry = entryIn(text);
        const holder =
            ownerIn(made, optionsIn, name, (each) => each, entry) ??
            theirs.findLast((each) => entryIn(each.text) === entry)?.owner;
        if (!holder || holder === author) {
            return next;
        }
        const landed = commit(next, (each) => each === next.changes[i]);
        const stretch = [from, from + text.length] as const;
        const was = state.playing.slice(from, to);
        return rebase(landed, stretch, was, holder, isNone);
    }, state);
}

/** `state` with the entries that `author` took out playing still, where they were. */
function withGone(
    state: State,
    [was, playing]: OptionsIn,
    author: string,
    optionsIn: OptionsAt,
): State | null {
    const olds = [...entriesByName(was)];
    let next = state;
    for (const [i, [name, { end, start }]] of olds.entries()) {
        const options = optionsIn(next.playing);
        if (!options) {
            return null;
        }
        const entries = entriesByName(options);
        if (entries.has(name)) {
            continue;
        }
        const [prior, after] = [olds.at(i - 1), olds.at(i + 1)];
        const [at, text] =
            i > 0 && prior
                ? [entries.get(prior[0])!.end, playing.slice(prior[1].end, end)]
                : [
                      [...entries.values()].at(0)?.start ?? options.start + 1,
                      playing.slice(start, after?.[1].start ?? end),
                  ];
        if (next.changes.some((change) => change.from < at && at < change.to)) {
            return null;
        }
        next = rebase(next, [at, at], text, author, isNone);
    }
    return next;
}

/** How much code is in some text, beside space and commas. */
const codeIn = (text: string): number => text.replace(/[\s,]/g, '').length;

/** Options, and the patch that they are in. */
type OptionsIn = readonly [options: Options, source: string];

/** Whether all that has to run in order does so in both, with the same comments. */
function isSameRun(one: OptionsIn, other: OptionsIn): boolean {
    const [before, after] = [one, other].map(([options, source]) => {
        const { comments, program } = readPatch(source).tree.parsed;
        return JSON.stringify([
            comments.map(({ end, start }) => source.slice(start, end)).sort(),
            orderedEntries(program, options),
        ]);
    });
    return before === after;
}

/** Each entry with its value, whatever order they are in. */
const valuesIn = (options: Options, source: string): string =>
    [...entriesByName(options)]
        .map(([name, { value }]) =>
            JSON.stringify([name, codeAt(source, value)]),
        )
        .sort()
        .join();
