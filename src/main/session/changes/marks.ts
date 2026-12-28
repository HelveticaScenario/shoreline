import {
    applyEdits,
    offsetBefore,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, isMark, marked, type State, updateOf } from './changes';
import { type Fault, faultsIn } from './faults';
import { commasFor } from './commas';
import { readPatch } from './patches';

/**
 * The braces and commas around entries. People hold entries, and an update has
 * what it takes to write its own: the braces they are in, whoever typed those,
 * and a comma between each two.
 */

const isOpening = ({ text }: Change) => /^[\s,]*\{\s*$/.test(text);
const isBrace = ({ text }: Change) => /^[\s,]*[{}]\s*$/.test(text);

/** The first and the last of what new options have for braces. */
type Braces = readonly [first: number, last: number];

/**
 * The braces of new options: new code in one place of what plays, each brace a
 * change of its own. Those of one performer are a pair before any other two are.
 */
function bracesIn({ changes, playing }: State): Braces[] {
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

/** Whether a change is one of the two braces of new options. */
export const isBraceOf = (state: State, change: Change): boolean =>
    isMark(state.playing, change) &&
    isBrace(change) &&
    bracesIn(state).some((pair) =>
        pair.some((k) => state.changes[k] === change),
    );

/** The braces that others typed around any of `plays`. */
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

/** The update that `plays` make, with the commas that it takes to play. */
export function mend(state: State, plays: ReadonlySet<Change>): Mended {
    const isPicked = (change: Change) => plays.has(change);
    const plain = updateOf(state, isPicked);
    const { edits, text } = applyEdits(plain, commasFor(state, plays, plain));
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
