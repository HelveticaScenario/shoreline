import {
    type DirtySlotFacet,
    diffSlotFacets,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    readPatchTree,
    sameProgram,
    type SourceSpan,
} from '@shoreline/lang';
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

/** Whether two texts are the same code, whatever their layout and quotes. */
export function isSameCode(before: string, after: string): boolean {
    const [was, is] = [readPatch(before), readPatch(after)];
    // Code that does not parse can read as code that does.
    return (
        before === after ||
        (was.broken.length === is.broken.length &&
            sameProgram(was.tree.parsed, is.tree.parsed))
    );
}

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
}

/** What differs in a statement that played as `was`, by the text it is in. */
export function differencesIn(
    was: PatchSlotNode,
    slot: PatchSlotNode,
    paramResolver: FacetParamResolver | undefined,
): Difference[] {
    const facets = diffSlotFacets(
        was.sourceText,
        slot.sourceText,
        slot.id,
        slot.span.start,
        paramResolver,
    ).map(({ committedSpan, facetId, kind, span }) => ({
        facetIds: [facetId],
        kind,
        now: kind === 'removed' ? null : span,
        played: committedSpan && {
            end: committedSpan.end + was.span.start,
            start: committedSpan.start + was.span.start,
        },
    }));
    const codeIn = { now: partOf(slot), played: partOf(was) };
    const out: Difference[] = [];
    for (let i = 0; i < facets.length; i += out.at(-1)!.facetIds.length) {
        const rest = facets.slice(i);
        const added = rest.slice(0, movedIn(rest, 'played', 'now', codeIn));
        const gone = rest.slice(0, movedIn(rest, 'now', 'played', codeIn));
        const moved = added.length > gone.length ? added : gone;
        const { kind, now, played } = moved.at(-1)!;
        out.push({
            facetIds: moved.flatMap(({ facetIds }) => facetIds),
            kind,
            now: now && moved[0].now,
            played: played && moved[0].played,
        });
    }
    return out;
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
