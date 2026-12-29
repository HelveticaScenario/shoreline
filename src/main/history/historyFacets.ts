import { slotLabelOf, type FacetParamResolver } from '@shoreline/lang';
import { slotChanges, type SlotChange } from '../../shared/historySlots';

const MAX_ENTRIES = 6;
/** New text this short is shown beside its facet's label. */
const SHORT_TEXT = 16;

/** The entries of one slot whose text changed: one per changed facet, or its name alone. */
function changedEntries(
    change: Extract<SlotChange, { kind: 'changed' }>,
): string[] {
    const { facets, slot } = change;
    const name = slotLabelOf(slot.id);
    if (
        facets.length === 0 ||
        facets.some(({ facetKey }) => facetKey === null || facetKey === 'body')
    ) {
        return [name];
    }
    return facets.map(({ kind, label, span }) => {
        const text = slot.sourceText.slice(
            span.start - slot.span.start,
            span.end - slot.span.start,
        );
        return kind !== 'removed' &&
            text !== label &&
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
 * changed facet, at most six entries and a `+N more`. A statement that only got
 * another layout is left out, unless that is all that changed.
 */
export function summarizeFacets(
    parentSrc: string | null,
    src: string,
    paramResolver?: FacetParamResolver,
): string[] {
    const changes = slotChanges(parentSrc ?? '', src, paramResolver);
    const code = changes.filter(
        (change) => change.kind !== 'changed' || change.facets.length > 0,
    );
    // Layout and comments only count where nothing else changed.
    const entries = (code.length > 0 ? code : changes).flatMap((change) =>
        change.kind === 'changed'
            ? changedEntries(change)
            : [
                  `${change.kind === 'added' ? '+' : '−'}${slotLabelOf(change.slot.id)}`,
              ],
    );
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
    paramResolver?: () => FacetParamResolver | undefined,
): T {
    try {
        return {
            ...node,
            facets: summarizeFacets(parentSrc, node.src, paramResolver?.()),
        };
    } catch (error) {
        console.warn('History facet summary failed:', error);
        return node;
    }
}
