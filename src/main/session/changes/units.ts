import {
    type FacetParamResolver,
    type Hunk,
    lcsPairs,
    pairSlots,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, growth } from './changes';
import {
    type Difference,
    type Differences,
    differencesIn,
    type Patch,
} from './patches';
import { meets } from './places';

/** A part of a statement that is one edit: where it plays, and where it is. */
export interface Unit {
    readonly played: SourceSpan | null;
    readonly now: SourceSpan | null;
    /**
     * Whether an edit to any of it is one to all of it: never, or only if nobody
     * else has changed some of it.
     */
    readonly whole: 'never' | 'alone';
    /** Whether it is part of an options object that is new too. */
    readonly isInOptions?: boolean;
    /** Whether it is one of the braces of such an object. */
    readonly isBrace?: boolean;
    /** Whether it is an entry put in an object, or taken out of one. */
    readonly isEntry?: boolean;
}

/** What differs between what plays and an update, and what it is told by. */
export interface Units {
    readonly units: readonly Unit[];
    /** Statements that play and are still there, with where they are in each. */
    readonly kept: readonly Hunk[];
    /** Entries of objects that play and are still there, in that order. */
    readonly keptEntries: readonly Hunk[];
    /** Those of `kept` where nothing but the space is different. */
    readonly respaced: readonly Hunk[];
    /** Comments between statements, other than statements commented out. */
    readonly addedComments: readonly SourceSpan[];
    readonly goneComments: readonly SourceSpan[];
    /** The other statements there are, and where those that are gone play. */
    readonly added: readonly SourceSpan[];
    readonly gone: readonly SourceSpan[];
}

const wholeOf = {
    added: 'alone',
    modified: 'alone',
    removed: 'never',
    // Modules in another order are a new chain.
    structural: 'alone',
} as const;

/** Where a statement is, less the space after it. */
const codeOf = ({
    sourceText,
    span: { start },
}: {
    readonly sourceText: string;
    readonly span: SourceSpan;
}): SourceSpan => ({ end: start + sourceText.trimEnd().length, start });

const meetsAt = (a: SourceSpan, b: SourceSpan) =>
    a.start <= b.end && b.start <= a.end;

/** Where the text with `own` made has what plays at `span`, or replaces it. */
function reachOf(span: SourceSpan, own: readonly Change[]): SourceSpan {
    let { end, start } = span;
    let shift = 0;
    let i = 0;
    while (i < own.length) {
        let j = i + 1;
        while (j < own.length && own[j].from === own[j - 1].to) {
            j++;
        }
        const { from } = own[i];
        const grown = shift + growth(own.slice(i, j));
        const { to } = own[j - 1];
        if (to < span.start) {
            start = span.start + grown;
        } else if (from <= span.start) {
            start = from + shift;
        }
        if (from <= span.end) {
            end = Math.max(to, span.end) + grown;
        }
        shift = grown;
        i = j;
    }
    return { end, start };
}

/** Whether a statement is one that plays in a comment, with that taken out. */
const isUncommented = (
    { source, tree }: Patch,
    { sourceText, span }: PatchSlotNode,
    own: readonly Change[],
): boolean =>
    tree.parsed.comments.some(({ end, start }) => {
        const [mark, word] =
            /^\/\/\s*([\w$]*)/.exec(source.slice(start, end)) ?? [];
        return (
            mark !== undefined &&
            word === /^[\w$]*/.exec(sourceText)![0] &&
            reachOf({ end, start: start + mark.length - word.length }, own)
                .start === span.start
        );
    });

/** What differs in a statement, with the braces of new options on their own. */
function partsOf(differences: readonly Difference[]): Unit[] {
    const isEmpty = ({ now, options }: Difference) =>
        options !== undefined && now?.start === options.start;
    const braces = differences.flatMap(({ options }, i) =>
        options && options.start !== differences[i - 1]?.options?.start
            ? [options.start, options.end - 1]
            : [],
    );
    return [
        ...differences
            .filter((each) => !isEmpty(each))
            .map(({ isEntry, kind, now, options, played }) => ({
                isEntry,
                isInOptions: options !== undefined,
                now,
                played,
                whole: wholeOf[kind],
            })),
        ...braces.map((start) => ({
            isBrace: true,
            isInOptions: true,
            now: { end: start + 1, start },
            played: null,
            whole: 'never' as const,
        })),
    ];
}

/**
 * Units in which each entry of a list that was changed is told as the one that
 * is where it was, and not as one written beside it.
 */
function inPlace(units: readonly Unit[], own: readonly Change[]): Unit[] {
    const out = [...units];
    /** Where what replaced all of an entry is, or what is there. */
    const placeOf = (played: SourceSpan) => {
        const k = own.findIndex(
            ({ from, to }) => from <= played.start && played.end <= to,
        );
        if (k === -1) {
            return reachOf(played, own);
        }
        const start = own[k].from + growth(own.slice(0, k));
        return { end: start + own[k].text.length, start };
    };
    units.forEach((added, j) => {
        const i = out.findIndex(
            ({ isEntry, now, played }) =>
                !isEntry &&
                now !== null &&
                played !== null &&
                meets(added.now, placeOf(played)) &&
                added.now?.start === placeOf(played).start &&
                !meets(now, placeOf(played)),
        );
        if (added.now && !added.played && i !== -1) {
            out[j] = { ...added, now: out[i].now };
            out[i] = { ...out[i], now: added.now };
        }
    });
    return out;
}

/**
 * The entries that an object has still, and those of them that are elsewhere in
 * it. Of two that are the other way round, that is the one that `own` took out.
 */
function movedBy(
    own: readonly Change[],
    { kept, moved }: Pick<Differences, 'kept' | 'moved'>,
): [stayed: readonly Hunk[], moved: readonly Hunk[]] {
    const isOut = (entry: Hunk) =>
        own.some(({ from, to }) => from <= entry.from && entry.to <= to);
    let [stayed, elsewhere] = [kept, moved];
    for (const entry of moved) {
        const passed = stayed.filter(
            ({ a, from }) => a < entry.a !== from < entry.from,
        );
        if (!isOut(entry) && passed.every(isOut)) {
            stayed = [
                ...stayed.filter((each) => !passed.includes(each)),
                entry,
            ];
            elsewhere = [
                ...elsewhere.filter((each) => each !== entry),
                ...passed,
            ];
        }
    }
    return [stayed, elsewhere];
}

/** The entries that have no other in them, in order. */
const innermost = (entries: readonly Hunk[]): Hunk[] =>
    entries
        .filter(
            (each) =>
                !entries.some(
                    (other) =>
                        other !== each &&
                        each.a <= other.a &&
                        other.b <= each.b,
                ),
        )
        .sort((one, other) => one.a - other.a);

/** Everything that differs between what plays and `now`. */
export function unitsOf(
    played: Patch,
    now: Patch,
    own: readonly Change[],
    paramResolver: FacetParamResolver | undefined,
): Units {
    const units: Unit[] = [];
    const kept: Hunk[] = [];
    const keptEntries: Hunk[] = [];
    const respaced: Hunk[] = [];
    const isKept = new Set<PatchSlotNode>();
    const pairs = pairSlots(played.tree.slots, now.tree.slots);
    const here = now.tree.slots.filter((slot) => {
        const was = pairs.get(slot);
        return was && meetsAt(reachOf(was.span, own), slot.span);
    });
    // One that others have come before is not where it was: it is deleted there
    // and written anew.
    for (const { ci, li } of lcsPairs(
        here.length,
        played.tree.slots.length,
        (i, j) => pairs.get(here[i]) === played.tree.slots[j],
    )) {
        const slot = here[ci];
        const was = played.tree.slots[li];
        isKept.add(slot).add(was);
        kept.push({
            a: slot.span.start,
            b: codeOf(slot).end,
            from: was.span.start,
            to: was.span.end,
        });
    }
    for (const slot of now.tree.slots) {
        const was = isKept.has(slot) && pairs.get(slot);
        if (slot.broken) {
            continue;
        }
        if (!was) {
            const whole = isUncommented(played, slot, own) ? 'never' : 'alone';
            units.push({ now: slot.span, played: null, whole });
        } else if (was.sourceText !== slot.sourceText) {
            const { differences, ...entries } = differencesIn(
                was,
                slot,
                paramResolver,
            );
            const [stayed, moved] = movedBy(own, entries);
            keptEntries.push(...innermost(stayed));
            if (differences.length === 0 && moved.length === 0) {
                respaced.push(...kept.filter(({ a }) => a === slot.span.start));
            }
            // An entry put elsewhere is deleted there and written anew.
            const isMoved = ({ now: is }: Difference) =>
                moved.some(({ a, b }) => is && a <= is.start && is.end <= b);
            units.push(
                ...inPlace(
                    partsOf(differences.filter((each) => !isMoved(each))),
                    own,
                ),
                ...moved.flatMap(({ a, b, from, to }) => [
                    {
                        isEntry: true,
                        now: { end: b, start: a },
                        played: null,
                        whole: wholeOf.added,
                    },
                    {
                        isEntry: true,
                        now: null,
                        played: { end: to, start: from },
                        whole: wholeOf.removed,
                    },
                ]),
            );
        }
    }
    for (const slot of played.tree.slots) {
        if (!isKept.has(slot)) {
            units.push({ now: null, played: codeOf(slot), whole: 'never' });
        }
    }
    const others = ({ tree }: Patch) =>
        tree.slots.filter((slot) => !isKept.has(slot));
    const [added, gone] = [others(now), others(played)];
    // One with the name of a statement that `was` there is that commented out.
    const commentsIn = (
        { source, tree }: Patch,
        was: readonly PatchSlotNode[],
    ) =>
        tree.parsed.comments.filter(({ end, start }) => {
            const words = source.slice(start, end).split(/[^\w$]+/);
            return (
                !was.some(
                    ({ name }) => name !== null && words.includes(name),
                ) &&
                !tree.slots.some(
                    ({ span }) => span.start <= start && end <= span.end,
                )
            );
        });
    return {
        added: added.map(codeOf),
        addedComments: commentsIn(now, gone),
        gone: gone.map(codeOf),
        goneComments: commentsIn(played, added),
        kept,
        keptEntries,
        respaced,
        units,
    };
}
