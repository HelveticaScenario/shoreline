/**
 * Semantic facets: the parts of a top-level slot (a track's mute/solo, a
 * module's param, a chain step) that change on their own, so that each peer
 * can claim and apply its own edits to a shared slot.
 */
export {
    belongsToSlot,
    FACET_SEPARATOR,
    facetCovers,
    facetsConflict,
    formatFacetLabel,
    makeFacetId,
    parseFacetId,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ParsedFacetId,
    type SlotFacet,
    type SlotFacetDiff,
    type SplicedSlotResult,
} from './facets/ids';
export {
    createFacetParamResolver,
    type FacetParamResolver,
} from './facets/params';
export { diffSlotFacets, spliceSlotFacets } from './facets/slotSplice';
