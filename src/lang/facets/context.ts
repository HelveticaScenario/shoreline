import type { ShorelineNode, SourceSpan } from '../ast';
import {
    makeFacetId,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ItemJoint,
} from './ids';
import type { FacetParamResolver } from './params';

/** An entry of an object that is in the committed text and in the live text. */
export interface SharedEntry {
    readonly committedSpan: SourceSpan;
    readonly span: SourceSpan;
    /** Whether it is somewhere else among the others that both have. */
    readonly isMoved: boolean;
}

/** One diff of a slot's committed text against its live text. */
export interface DiffContext {
    readonly slotId: string;
    readonly committedSource: string;
    readonly liveSource: string;
    /** Where the live slot starts in its document, for the facets' spans. */
    readonly liveOffset: number;
    /** The facets found so far. */
    readonly facets: DirtySlotFacet[];
    /** The entries of objects found so far that both texts have. */
    readonly shared: SharedEntry[];
    readonly paramsOf: FacetParamResolver;
    /** Whether entries that only moved are each a facet where they were and are. */
    readonly tellsMoves: boolean;
    /** Diffs two nested expressions in this same diff. */
    readonly diffExpr: (
        cNode: ShorelineNode,
        lNode: ShorelineNode,
        prefix: string,
        label: string,
    ) => void;
}

/** A span of the live slot, in its document. */
const inDocument = (
    { liveOffset }: DiffContext,
    { end, start }: SourceSpan,
): SourceSpan => ({ end: end + liveOffset, start: start + liveOffset });

/** Reports an entry that both texts have. */
export function reportShared(
    ctx: DiffContext,
    committed: SourceSpan,
    live: SourceSpan,
    isMoved: boolean,
): void {
    ctx.shared.push({
        committedSpan: { end: committed.end, start: committed.start },
        isMoved,
        span: inDocument(ctx, live),
    });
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
    {
        isEntry,
        isNothing,
        joint,
        options,
    }: Pick<DirtySlotFacet, 'isEntry' | 'isNothing' | 'joint' | 'options'> = {},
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
        ...(isEntry && { isEntry }),
        ...(isNothing && { isNothing }),
        ...(joint && { joint }),
        kind,
        label,
        ...(options && { options: inDocument(ctx, options) }),
        slotId: ctx.slotId,
        span: inDocument(ctx, { end, start }),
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
