import {
    applyEdits,
    codePieces,
    type EditedText,
    offsetBefore,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import {
    type Change,
    isMark,
    marked,
    type State,
    textOf,
    updateOf,
} from './changes';
import { type Fault, faultsIn } from './faults';
import { commasFor } from './commas';
import { readPatch } from './patches';
import { type Place, placesOf } from './places';
import { depthOf } from './telling';

/**
 * The braces and commas around entries. People hold entries, and an update has
 * what it takes to write its own: the braces they are in, whoever typed those,
 * and a comma between each two.
 */

export const isOpening = ({ text }: Change) => /^[\s,]*\{\s*$/.test(text);
export const isBrace = ({ text }: Change) => /^[\s,]*[{}]\s*$/.test(text);

/** The first and the last of what new options have for braces. */
type Braces = readonly [first: number, last: number];

/**
 * The braces of new options: new code in one place of what plays, each brace a
 * change of its own. Those of one performer are a pair before any other two are.
 */
export function bracesIn({ changes, playing }: State): Braces[] {
    const pairs: Braces[] = [];
    /** Pairs up some braces, and gives back those that are in no pair. */
    const pairUp = (braces: readonly number[]): number[] => {
        const open: number[] = [];
        const left: number[] = [];
        for (const k of braces) {
            const first = isOpening(changes[k]) ? undefined : open.pop();
            if (first !== undefined) {
                pairs.push([first, k]);
            } else {
                (isOpening(changes[k]) ? open : left).push(k);
            }
        }
        return [...left, ...open];
    };
    for (let k = 0; k < changes.length;) {
        const { from, to } = changes[k];
        const isHere = (change: Change) =>
            change.from === from && change.to === from;
        const braces: number[] = [];
        let isMore = true;
        while (isMore) {
            const change = changes[k];
            if (isHere(change) && isMark(playing, change)) {
                braces.push(...(isBrace(change) ? [k] : []));
            }
            k++;
            isMore = from === to && k < changes.length && isHere(changes[k]);
        }
        const owners = new Set(braces.map((each) => changes[each].owner));
        const left = [...owners].flatMap((owner) =>
            pairUp(braces.filter((each) => changes[each].owner === owner)),
        );
        pairUp(left.sort((one, other) => one - other));
    }
    return pairs;
}

/** Whether the brace that is at a place of a text has one comma before it, if any. */
function isPartedAt(text: string, at: number): boolean {
    const { pieces } = codePieces(text.slice(0, at));
    const last = pieces.findLastIndex((piece) => piece.text !== ',');
    const commas = pieces.length - 1 - last;
    const isAfterValue = /[\w$'"`)\]}]$/.test(pieces[last]?.text ?? '');
    return commas === (isAfterValue ? 1 : 0);
}

/**
 * Whether an opening brace is apart from the code before it, as everyone sees it
 * or by what its author wrote alone.
 */
export function isParted(state: State, brace: Change): boolean {
    const own = state.changes.filter(({ owner }) => owner === brace.owner);
    return [state.changes, own].some((changes) => {
        const { start } = placesOf(changes).find(
            ({ change }) => change === brace,
        )!;
        return isPartedAt(
            textOf({ ...state, changes }),
            start + brace.text.indexOf('{'),
        );
    });
}

/** Whether a change is one of the two braces of new options. */
export const isBraceOf = (state: State, change: Change): boolean =>
    isMark(state.playing, change) &&
    isBrace(change) &&
    bracesIn(state).some((pair) =>
        pair.some((k) => state.changes[k] === change),
    );

/** The braces that others typed around any of `plays`, where those can play. */
export function bracesAround(
    state: State,
    plays: ReadonlySet<Change>,
): Change[] {
    const { changes } = state;
    const pairs = bracesIn(state);
    const isPlayed = (k: number) => plays.has(changes[k]);
    const own = pairs.filter((pair) => pair.every(isPlayed));
    return pairs
        .filter(
            ([first, last]) =>
                changes
                    .slice(first, last + 1)
                    .some((_, i) => isPlayed(first + i)) &&
                (isPlayed(first) || isParted(state, changes[first])) &&
                // Those that are only partly in a pair of theirs are stray.
                !own.some(
                    ([start, end]) =>
                        (start < first && first < end && end < last) ||
                        (first < start && start < last && last < end),
                ),
        )
        .flat()
        .map((k) => changes[k])
        .filter((change) => !plays.has(change));
}

/** An update with the commas between its entries. */
interface Mended {
    readonly source: string;
    /** Those commas, as edits to what plays without them. */
    readonly edits: readonly SourceEdit[];
}

/** The two braces that some entries go in, as edits to an update. */
type Pair = readonly [open: SourceEdit, close: SourceEdit];

/**
 * The braces that entries in `plays` can go in where someone else has deleted
 * only one of those that they were written in, or the comma before both.
 */
function strayPairs(state: State, plays: ReadonlySet<Change>): Pair[] {
    const { changes, playing } = state;
    const isTheirs = (k: number) => !plays.has(changes[k]);
    const all = bracesIn(state);
    const unparted = all.filter(
        (pair) => pair.every(isTheirs) && !isParted(state, changes[pair[0]]),
    );
    const pairs = all.filter((pair) => !unparted.includes(pair));
    const isIn = (k: number) =>
        pairs.some(([first, last]) => first <= k && k <= last);
    const places = placesOf(changes.filter((change) => plays.has(change)));
    /** Braces around the entries that go with change `k`, of those that `has` has. */
    const around = (k: number, has: (i: number) => boolean): Pair[] => {
        const entries = places.filter(({ change }) => {
            const i = changes.indexOf(change);
            return (
                isAt(change, changes[k]) &&
                !isMark(playing, change) &&
                !isIn(i) &&
                has(i)
            );
        });
        const [first, last] = [entries.at(0), entries.at(-1)];
        return first && last ? [pairAround(first, last)] : [];
    };
    return [
        ...unparted.flatMap(([first, last]) =>
            around(first, (i) => first < i && i < last),
        ),
        ...changes.flatMap((brace, k): Pair[] => {
            const isStray =
                isAt(brace, brace) &&
                isMark(playing, brace) &&
                isBrace(brace) &&
                isTheirs(k) &&
                !isIn(k);
            // The other one can be in more that someone wrote.
            const depth = isStray
                ? depthOf(
                      changes
                          .filter((change) => isAt(change, brace))
                          .map(({ text }) => text)
                          .join(''),
                  )
                : 0;
            const isAlone = isOpening(brace) ? depth > 0 : depth < 0;
            return isAlone ? around(k, (i) => i < k !== isOpening(brace)) : [];
        }),
    ];
}

/** Whether a change only adds code, right where another one starts. */
const isAt = ({ from, to }: Change, other: Change) =>
    from === other.from && to === other.from;

function pairAround(first: Place, last: Place): Pair {
    const start = first.start + first.change.text.search(/[^\s,]/);
    const { end } = last;
    const isInNote = codePieces(last.change.text).comments.some(
        (note) =>
            note.end === last.change.text.length &&
            last.change.text.startsWith('//', note.start),
    );
    return [
        { end: start, start, text: '{ ' },
        { end, start: end, text: isInNote ? '\n}' : ' }' },
    ];
}

/** `plain` with `commas`, and the braces of `pairs` around what goes in them. */
function withBraces(
    plain: string,
    commas: readonly SourceEdit[],
    pairs: readonly Pair[],
): EditedText {
    const opens = pairs.map(([open]) => {
        const { start } = open;
        const isApart =
            /[,([{:]\s*$/.test(plain.slice(0, start)) ||
            commas.some(
                (comma) =>
                    comma.end <= start &&
                    plain.slice(comma.end, start).trim() === '' &&
                    comma.text.includes(','),
            );
        return isApart ? open : { ...open, text: `, ${open.text}` };
    });
    // Where they meet, a brace closes before a comma, and one opens after it.
    return applyEdits(plain, [
        ...pairs.map(([, close]) => close),
        ...commas,
        ...opens,
    ]);
}

/** The update that `plays` make, with the commas and braces that it takes to play. */
export function mend(state: State, plays: ReadonlySet<Change>): Mended {
    const isPicked = (change: Change) => plays.has(change);
    const plain = updateOf(state, isPicked);
    const commas = commasFor(state, plays, plain);
    const withPairs = (pairs: readonly Pair[]) =>
        withBraces(plain, commas, pairs);
    const faultsWith = (pairs: readonly Pair[]) =>
        faultsIn(state, readPatch(withPairs(pairs).text)).length;
    // Only those that it does not play without.
    const stray = strayPairs(state, plays);
    const needed = stray.reduce((pairs, pair) => {
        const rest = pairs.filter((each) => each !== pair);
        return faultsWith(rest) <= faultsWith(pairs) ? rest : pairs;
    }, stray);
    const { edits, text } = withPairs(needed);
    const source = marked(state, isPicked, text);
    return { edits: source === plain ? [] : edits, source };
}

/** What cannot play in an update, where it is without the commas of `mend`. */
interface Faults {
    readonly faults: readonly Fault[];
    /** What cannot play without those commas. */
    readonly without: readonly Fault[];
}

/** An update with its commas, and what cannot play in it. */
export function checked(
    state: State,
    plays: ReadonlySet<Change>,
): Mended & Faults {
    const mended = mend(state, plays);
    const plain = updateOf(state, (change) => plays.has(change));
    const without = plays.size > 0 ? faultsIn(state, readPatch(plain)) : [];
    if (mended.source === plain) {
        return { ...mended, faults: without, without };
    }
    const edited = applyEdits(plain, mended.edits);
    const found = faultsIn(state, readPatch(mended.source));
    const back = ({ end, start }: SourceSpan): SourceSpan => ({
        end: offsetBefore(edited, end),
        start: offsetBefore(edited, start),
    });
    const faults = found.map(({ name, span, twin }) => ({
        name,
        span: back(span),
        twin: twin && { ...twin, span: back(twin.span) },
    }));
    return { ...mended, faults, without };
}

/** An update as it reads with its commas right. */
export interface Legible {
    /** The update with those commas put in, and a space for each taken out. */
    readonly source: string;
    /** Where each one that was put in goes in the update, in order. */
    readonly commas: readonly number[];
}

/** The update that `plays` make, as it reads with the commas of `commasFor`. */
export function legible(state: State, plays: ReadonlySet<Change>): Legible {
    const plain = updateOf(state, (change) => plays.has(change));
    const edits = commasFor(state, plays, plain);
    const { text: source } = applyEdits(
        plain,
        edits.map(({ end, start, text }) => ({
            end,
            start,
            text:
                start < end
                    ? plain.slice(start, end).replace(',', ' ')
                    : text.slice(0, 1),
        })),
    );
    return {
        commas: edits.flatMap(({ end, start }) => (start < end ? [] : [start])),
        source,
    };
}

/** Where a place in an update is with `commas` put in, after one put there. */
export const withCommas = (commas: readonly number[], at: number): number =>
    at + commas.filter((comma) => comma <= at).length;

/** Where a place in a text with `commas` put in is without them. */
export const withoutCommas = (commas: readonly number[], at: number): number =>
    at - commas.filter((comma, i) => comma + i < at).length;
