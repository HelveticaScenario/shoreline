import type { ShorelineNode, SourceSpan } from '../ast';
import { applyEdits } from '../textEdit';
import {
    isFacetSelected,
    makeFacetId,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ItemJoint,
} from './ids';
import type { FacetParamResolver } from './params';

/**
 * One diff of a slot's committed text against its live text. With `selected`,
 * it also splices the facets those claims cover onto the committed text.
 */
export interface DiffContext {
    readonly slotId: string;
    readonly committedSource: string;
    readonly liveSource: string;
    /** Where the live slot starts in its document, for the facets' spans. */
    readonly liveOffset: number;
    readonly facets: DirtySlotFacet[];
    readonly resolveParamName: FacetParamResolver;
    /** Diffs two nested expressions in this same diff. */
    readonly diffExpr: (
        cNode: ShorelineNode,
        lNode: ShorelineNode,
        prefix: string,
        label: string,
    ) => string;
    /** Claim IDs to apply, or null to report facets only. */
    readonly selected: ReadonlySet<string> | null;
    /** Facet IDs applied so far. */
    readonly applied: Set<string>;
}

export interface TextReplace {
    start: number;
    end: number;
    text: string;
}

/**
 * Reports a dirty facet at `liveSpan` of the live text, and returns whether
 * the claims cover it, in which case it counts as applied.
 */
export function takeFacet(
    ctx: DiffContext,
    facetKey: string,
    kind: DirtyFacetKind,
    label: string,
    liveSpan: SourceSpan,
    committed: SourceSpan | null,
    joint?: ItemJoint,
): boolean {
    const facetId = reportFacet(
        ctx,
        facetKey,
        kind,
        label,
        liveSpan,
        committed,
        joint,
    );
    if (!isSelected(ctx, facetId)) {
        return false;
    }
    ctx.applied.add(facetId);
    return true;
}

/**
 * Reports a dirty facet at a span of the live text, in place of `committed` in
 * the committed text, and returns its ID.
 */
export function reportFacet(
    ctx: DiffContext,
    facetKey: string,
    kind: DirtyFacetKind,
    label: string,
    { end, start }: SourceSpan,
    committed: SourceSpan | null,
    joint?: ItemJoint,
): string {
    const facetId = makeFacetId(ctx.slotId, facetKey);
    ctx.facets.push({
        committedSpan: committed,
        committedText: committed && committedText(ctx, committed),
        facetId,
        facetKey,
        ...(joint && { joint }),
        kind,
        label,
        slotId: ctx.slotId,
        span: { end: end + ctx.liveOffset, start: start + ctx.liveOffset },
    });
    return facetId;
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

export function isSelected(ctx: DiffContext, facetId: string): boolean {
    return ctx.selected !== null && isFacetSelected(ctx.selected, facetId);
}

export function committedText(ctx: DiffContext, span: SourceSpan): string {
    return ctx.committedSource.slice(span.start, span.end);
}

export function liveText(ctx: DiffContext, span: SourceSpan): string {
    return ctx.liveSource.slice(span.start, span.end);
}

/** The committed text from `start` to `end`, with `replacements` made in it. */
export function committedWith(
    ctx: DiffContext,
    { end, start }: SourceSpan,
    replacements: readonly TextReplace[],
): string {
    const base = ctx.committedSource.slice(start, end);
    if (replacements.length === 0) {
        return base;
    }
    return applyEdits(
        base,
        replacements.map((rep) => ({
            end: rep.end - start,
            start: rep.start - start,
            text: rep.text,
        })),
    ).text;
}

/** Changes to one comma-separated list of the committed text. */
export interface ListChanges {
    /** Where the text between the brackets starts and ends. */
    readonly inside: SourceSpan;
    readonly items: readonly SourceSpan[];
    readonly removed: ReadonlySet<number>;
    /** Replacements inside kept items. */
    readonly replaced: readonly TextReplace[];
    /** Item texts to add after the last kept item. */
    readonly added: readonly string[];
    /** Space between the brackets and the items of a list written anew. */
    readonly pad: string;
}

/**
 * The edits that make `changes`, keeping what is written between kept items,
 * comments and line breaks included.
 */
export function listEdits({
    added,
    inside,
    items,
    pad,
    removed,
    replaced,
}: ListChanges): TextReplace[] {
    const kept = items.filter((_, i) => !removed.has(i));
    if (kept.length === 0) {
        if (items.length === 0 && added.length === 0) {
            return [];
        }
        const text = added.length > 0 ? `${pad}${added.join(', ')}${pad}` : '';
        return [{ ...inside, text }];
    }
    // An insertion goes before a deletion that starts where it does.
    const edits: TextReplace[] = [];
    if (added.length > 0) {
        const { end } = kept.at(-1)!;
        edits.push({
            end,
            start: end,
            text: added.map((t) => `, ${t}`).join(''),
        });
    }
    edits.push(...replaced);
    for (let first = 0; first < items.length; first++) {
        if (!removed.has(first)) {
            continue;
        }
        let last = first;
        while (removed.has(last + 1)) {
            last += 1;
        }
        const next = items[last + 1];
        edits.push(
            next
                ? { end: next.start, start: items[first].start, text: '' }
                : {
                      end: items[last].end,
                      start: items[first - 1].end,
                      text: '',
                  },
        );
        first = last;
    }
    return edits;
}
