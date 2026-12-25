import {
    type DirtySlotFacet,
    diffSlotFacets,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    readPatchTree,
    type SourceSpan,
} from '@shoreline/lang';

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

/** Something that differs in a statement, where it plays and where it is. */
export interface Difference {
    readonly facetId: string;
    readonly kind: DirtySlotFacet['kind'];
    readonly now: SourceSpan | null;
    readonly played: SourceSpan | null;
}

/** What differs in a statement that played as `was`, by the text it is in. */
export const differencesIn = (
    was: PatchSlotNode,
    slot: PatchSlotNode,
    paramResolver: FacetParamResolver | undefined,
): Difference[] =>
    diffSlotFacets(
        was.sourceText,
        slot.sourceText,
        slot.id,
        slot.span.start,
        paramResolver,
    ).map(({ committedSpan, facetId, kind, span }) => ({
        facetId,
        kind,
        now: kind === 'removed' ? null : span,
        played: committedSpan && {
            end: committedSpan.end + was.span.start,
            start: committedSpan.start + was.span.start,
        },
    }));
