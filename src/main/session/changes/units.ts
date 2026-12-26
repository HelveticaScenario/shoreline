import {
    type FacetParamResolver,
    type Hunk,
    lcsPairs,
    pairSlots,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, growth } from './changes';
import { differencesIn, type Patch } from './patches';

/** A part of a statement that is one edit: where it plays, and where it is. */
export interface Unit {
    readonly played: SourceSpan | null;
    readonly now: SourceSpan | null;
    /**
     * Whether an edit to any of it is one to all of it: never, only if nobody
     * else has changed some of it, or as far as what they changed.
     */
    readonly whole: 'never' | 'alone' | 'around';
}

/** What differs between what plays and an update, and what it is told by. */
export interface Units {
    readonly units: readonly Unit[];
    /** Statements that play and are still there, with where they are in each. */
    readonly kept: readonly Hunk[];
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
    structural: 'around',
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

/** Everything that differs between what plays and `now`. */
export function unitsOf(
    played: Patch,
    now: Patch,
    own: readonly Change[],
    paramResolver: FacetParamResolver | undefined,
): Units {
    const units: Unit[] = [];
    const kept: Hunk[] = [];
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
            units.push({ now: slot.span, played: null, whole: 'alone' });
        } else if (was.sourceText !== slot.sourceText) {
            units.push(
                ...differencesIn(was, slot, paramResolver).map((each) => ({
                    now: each.now,
                    played: each.played,
                    whole: wholeOf[each.kind],
                })),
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
        units,
    };
}
