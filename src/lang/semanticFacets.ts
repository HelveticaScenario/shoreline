/**
 * Semantic facets: the parts of a top-level slot (a track's mute/solo, a
 * module's param, a chain step) that change on their own, so that each edit can
 * be named, and shown with the peer that holds it.
 */
export {
    facetCovers,
    formatFacetLabel,
    makeFacetId,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ItemJoint,
} from './facets/ids';
export {
    createFacetParamResolver,
    type FacetParamResolver,
} from './facets/params';
export { diffSlotFacets } from './facets/slotDiff';
