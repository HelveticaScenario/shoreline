import {
    type DirtySlotFacet,
    diffSlot,
    type FacetParamResolver,
    type Hunk,
    oncePer,
    pairSlots,
    type PatchDocumentTree,
    type PatchSlotNode,
    readPatchTree,
    sameProgram,
    type SourceSpan,
    surePairs,
} from '@shoreline/lang';
import { type State, textOf } from './changes';
import { isSeparator } from './telling';

/** A text read as a patch. */
export interface Patch {
    readonly source: string;
    readonly tree: PatchDocumentTree;
    /** Where it does not parse. */
    readonly broken: readonly SourceSpan[];
}

/** Reads `source`, whatever in it does not parse. */
export function readPatch(source: string): Patch {
    const tree = readPatchTree(source);
    return { broken: tree.parsed.broken, source, tree };
}

/** The statement that plays of each one that everyone sees, also a renamed one. */
export const playedOf = oncePer(
    (state: State): ReadonlyMap<PatchSlotNode, PatchSlotNode> => {
        const live = readPatch(textOf(state)).tree.slots;
        const played = readPatch(state.playing).tree.slots;
        const was = pairSlots(live, played);
        const surePair = surePairs(played, live);
        return new Map(
            live.flatMap((slot) => {
                const pair = was.get(slot) ?? surePair(slot);
                return pair ? [[slot, pair]] : [];
            }),
        );
    },
);

/** Whether two texts are the same code, whatever their layout and quotes. */
export const isSameCode = (before: string, after: string): boolean =>
    before === after || isSamePatch(readPatch(before), readPatch(after));

export const isSamePatch = (was: Patch, is: Patch): boolean =>
    was.source === is.source ||
    // Code that does not parse can read as code that does.
    (was.broken.length === is.broken.length &&
        sameProgram(was.tree.parsed, is.tree.parsed));

/**
 * Something that differs in a statement, where it plays and where it is. An
 * argument put in or taken out before others is one difference.
 */
export interface Difference {
    /** Its facet, and those of the arguments it moves along. */
    readonly facetIds: readonly string[];
    readonly kind: DirtySlotFacet['kind'];
    readonly now: SourceSpan | null;
    readonly played: SourceSpan | null;
    /** For an entry of an options object that is new too, where that is. */
    readonly options?: SourceSpan;
    /** Whether it is an entry put in an object, or taken out of one. */
    readonly isEntry: boolean;
    /** Whether it is options with nothing in them, which are nobody's. */
    readonly isNothing: boolean;
}

export interface Differences {
    readonly differences: readonly Difference[];
    /**
     * The entries that it has still, of the objects where something differs:
     * those that are in the same order, and those that are not.
     */
    readonly kept: readonly Hunk[];
    readonly moved: readonly Hunk[];
}

/** What differs in a statement that played as `was`, by the text it is in. */
export function differencesIn(
    was: PatchSlotNode,
    slot: PatchSlotNode,
    paramResolver: FacetParamResolver | undefined,
): Differences {
    const diff = diffSlot(
        was.sourceText,
        slot.sourceText,
        slot.id,
        slot.span.start,
        paramResolver,
    );
    const [kept, moved] = [false, true].map((isMoved) =>
        diff.shared
            .filter((each) => each.isMoved === isMoved)
            .map(({ committedSpan, span }) => ({
                a: span.start,
                b: span.end,
                from: committedSpan.start + was.span.start,
                to: committedSpan.end + was.span.start,
            })),
    );
    const facets = diff.facets.map(
        ({
            committedSpan,
            facetId,
            isEntry,
            isNothing,
            kind,
            options,
            span,
        }) => ({
            facetIds: [facetId],
            isEntry: isEntry === true,
            isNothing: isNothing === true,
            kind,
            now: kind === 'removed' ? null : span,
            options,
            played: committedSpan && {
                end: committedSpan.end + was.span.start,
                start: committedSpan.start + was.span.start,
            },
        }),
    );
    const codeIn = { now: partOf(slot), played: partOf(was) };
    const out: Difference[] = [];
    for (let i = 0; i < facets.length; i += out.at(-1)!.facetIds.length) {
        const rest = facets.slice(i);
        const added = rest.slice(0, movedIn(rest, 'played', 'now', codeIn));
        const gone = rest.slice(0, movedIn(rest, 'now', 'played', codeIn));
        const same = added.length > gone.length ? added : gone;
        const { isEntry, kind, now, options, played } = same.at(-1)!;
        out.push({
            facetIds: same.flatMap(({ facetIds }) => facetIds),
            isEntry,
            isNothing: same.every((each) => each.isNothing),
            kind,
            now: now && same[0].now,
            options,
            played: played && same[0].played,
        });
    }
    return { differences: out, kept, moved };
}

/** The code of a statement at a place in the text it is in. */
const partOf =
    ({ sourceText, span }: PatchSlotNode) =>
    ({ end, start }: SourceSpan): string =>
        sourceText.slice(start - span.start, end - span.start);

type Side = 'now' | 'played';

/**
 * How many of `facets` one argument makes that is there in `to` and not in
 * `from`: its own, and that of each after it, which it moves along.
 */
function movedIn(
    facets: readonly Difference[],
    from: Side,
    to: Side,
    codeIn: Record<Side, (span: SourceSpan) => string>,
): number {
    let i = 0;
    for (; i + 1 < facets.length; i++) {
        const was = facets[i][from];
        const here = facets[i][to];
        const next = facets[i + 1][to];
        const isMoved =
            was &&
            here &&
            next &&
            codeIn[from](was) === codeIn[to](next) &&
            isSeparator(codeIn[to]({ end: next.start, start: here.end }));
        if (!isMoved) {
            break;
        }
    }
    return facets[i][from] ? 1 : i + 1;
}
