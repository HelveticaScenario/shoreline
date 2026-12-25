import type { ShorelineNode, SourceSpan } from '../ast';
import {
    makeFacetId,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ItemJoint,
} from './ids';
import type { FacetParamResolver } from './params';

/** One diff of a slot's committed text against its live text. */
export interface DiffContext {
    readonly slotId: string;
    readonly committedSource: string;
    readonly liveSource: string;
    /** Where the live slot starts in its document, for the facets' spans. */
    readonly liveOffset: number;
    /** The facets found so far. */
    readonly facets: DirtySlotFacet[];
    readonly resolveParamName: FacetParamResolver;
    /** Diffs two nested expressions in this same diff. */
    readonly diffExpr: (
        cNode: ShorelineNode,
        lNode: ShorelineNode,
        prefix: string,
        label: string,
    ) => void;
}

/**
 * Reports a dirty facet at a span of the live text, in place of `committed` in
 * the committed text.
 */
export function reportFacet(
    ctx: DiffContext,
    facetKey: string,
    kind: DirtyFacetKind,
    label: string,
    { end, start }: SourceSpan,
    committed: SourceSpan | null,
    joint?: ItemJoint,
): void {
    ctx.facets.push({
        committedSpan: committed && {
            end: committed.end,
            start: committed.start,
        },
        committedText:
            committed &&
            ctx.committedSource.slice(committed.start, committed.end),
        facetId: makeFacetId(ctx.slotId, facetKey),
        facetKey,
        ...(joint && { joint }),
        kind,
        label,
        slotId: ctx.slotId,
        span: { end: end + ctx.liveOffset, start: start + ctx.liveOffset },
    });
}

/**
 * What joins an item taken out of a list to the live items. `at` is where it
 * was in the live text, `hasBefore` whether a live item comes before it, and
 * `isFirst` whether it was the first of the committed list.
 */
export function jointOf(
    ctx: DiffContext,
    at: number,
    liveCount: number,
    hasBefore: boolean,
    isFirst: boolean,
): ItemJoint {
    if (hasBefore || liveCount === 0) {
        return { after: '', before: isFirst ? '' : ', ' };
    }
    // The live text keeps its own space after the bracket.
    return /\s/.test(ctx.liveSource[at] ?? '')
        ? { after: ',', before: ' ' }
        : { after: ', ', before: '' };
}
