import { formatFacetLabel, type FacetParamResolver } from '@shoreline/lang';
import {
    slotChanges,
    slotNameOf,
    type SlotChange,
} from '../../shared/historySlots';

const MAX_ENTRIES = 6;
/** New text this short is shown beside its facet's label. */
const SHORT_TEXT = 16;

/** The entries of one slot whose text changed: one per changed facet, or its name alone. */
function changedEntries(
    change: Extract<SlotChange, { kind: 'changed' }>,
): string[] {
    const { facets, slot } = change;
    const name = slotNameOf(slot);
    if (
        facets.length === 0 ||
        facets.some(({ facetKey }) => facetKey === null || facetKey === 'body')
    ) {
        return [name];
    }
    return facets.map((facet) => {
        const label = formatFacetLabel(facet.facetKey);
        const text = slot.sourceText.slice(
            facet.span.start - slot.span.start,
            facet.span.end - slot.span.start,
        );
        return facet.kind !== 'removed' &&
            text.length > 0 &&
            text.length < SHORT_TEXT &&
            !text.includes('\n')
            ? `${name}: ${label} ${text}`
            : `${name}: ${label}`;
    });
}

/**
 * What changed from `parentSrc` to `src`, for a history row: `+name` for an
 * added slot, `−name` for a removed one, and `name: facet value` for each
 * changed facet, at most six entries and a `+N more`.
 */
export function summarizeFacets(
    parentSrc: string | null,
    src: string,
    resolveParamName?: FacetParamResolver,
): string[] {
    const { after, before, changes } = slotChanges(
        parentSrc ?? '',
        src,
        resolveParamName,
    );
    const entries = [
        ...changes.flatMap((change) =>
            change.kind === 'added'
                ? [`+${slotNameOf(change.slot)}`]
                : changedEntries(change),
        ),
        ...before
            .filter((slot) => !after.has(slot.id))
            .map((slot) => `−${slotNameOf(slot)}`),
    ];
    const distinct = [...new Set(entries)];
    return distinct.length > MAX_ENTRIES
        ? [
              ...distinct.slice(0, MAX_ENTRIES),
              `+${distinct.length - MAX_ENTRIES} more`,
          ]
        : distinct;
}

/**
 * `node` with the facet summary of its change from `parentSrc`, or `node` as
 * it is when the summary fails: the summary only labels the node.
 */
export function withFacetSummary<T extends { src: string; facets: string[] }>(
    node: T,
    parentSrc: string | null,
    resolveParamName?: () => FacetParamResolver | undefined,
): T {
    try {
        return {
            ...node,
            facets: summarizeFacets(parentSrc, node.src, resolveParamName?.()),
        };
    } catch (error) {
        console.warn('History facet summary failed:', error);
        return node;
    }
}
