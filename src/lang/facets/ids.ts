import type { SourceSpan } from '../ast';

/** Separator between a top-level slot ID (`track:kick`) and a sub-slot facet key (`state`, `tr808.kick.tone`). */
const FACET_SEPARATOR = '::';

interface ParsedFacetId {
    readonly slotId: string;
    readonly facetKey: string | null;
}

export type DirtyFacetKind = 'modified' | 'added' | 'removed' | 'structural';

/** What joins a list item to the items around it. */
export interface ItemJoint {
    readonly before: string;
    readonly after: string;
}

/** A part of a slot whose live text differs from its committed text. */
export interface DirtySlotFacet {
    /** Canonical claim/facet ID (e.g. `track:kick::state`, `track:kick::tr808.kick.tone`). */
    readonly facetId: string;
    /** Enclosing top-level slot ID (e.g. `track:kick`). */
    readonly slotId: string;
    /** Sub-slot key after `::`, or null for whole-slot facets. */
    readonly facetKey: string | null;
    /** Short human-readable label (e.g. `mute/solo`, `pattern`, `tone`, `gain`). */
    readonly label: string;
    /** Exact UTF-16 span in the parsed source. */
    readonly span: SourceSpan;
    readonly kind: DirtyFacetKind;
    /** The code this changes, which plays until it is applied; null if added. */
    readonly committedText: string | null;
    /** Where that code is in the committed slot. */
    readonly committedSpan: SourceSpan | null;
    /** For an item taken out of a list, what would join it to those left. */
    readonly joint?: ItemJoint;
    /** For an entry of an options object that is new too, where that is. */
    readonly options?: SourceSpan;
    /** Whether it is an entry put in an object, or taken out of one. */
    readonly isEntry?: boolean;
    /** Whether it is options with nothing in them, which change nothing. */
    readonly isNothing?: boolean;
}

/** Splits a claim ID into its top-level slot ID and optional sub-slot facet key. */
function parseFacetId(claimId: string): ParsedFacetId {
    const idx = claimId.indexOf(FACET_SEPARATOR);
    if (idx === -1) {
        return { facetKey: null, slotId: claimId };
    }
    return {
        facetKey: claimId.slice(idx + FACET_SEPARATOR.length),
        slotId: claimId.slice(0, idx),
    };
}

/** Combines a top-level slot ID and facet key into a canonical facet claim ID. */
export function makeFacetId(slotId: string, facetKey: string): string {
    return `${slotId}${FACET_SEPARATOR}${facetKey}`;
}

/**
 * True when owning `claimId` covers `targetFacetId` (exact match, whole-slot
 * parent, or ancestor facet prefix).
 */
export function facetCovers(claimId: string, targetFacetId: string): boolean {
    if (claimId === targetFacetId) {
        return true;
    }
    const c = parseFacetId(claimId);
    const t = parseFacetId(targetFacetId);
    if (c.slotId !== t.slotId) {
        return false;
    }
    if (c.facetKey === null) {
        return true;
    }
    if (t.facetKey === null) {
        return false;
    }
    if (c.facetKey === 'body') {
        return (
            t.facetKey !== 'state' &&
            t.facetKey !== 'routing' &&
            t.facetKey !== 'delete'
        );
    }
    return (
        t.facetKey.startsWith(`${c.facetKey}.`) ||
        t.facetKey.startsWith(`${c.facetKey}/`)
    );
}

/** Names the argument, option or property `name` of what `owner` labels. */
export function nameWithin(owner: string, name: string): string {
    const what = owner
        .replace(/(^| )(argument|item)$/, '')
        .split('.')
        .at(-1);
    return what ? `${what}.${name}` : name;
}

/** Names an item of the list that `list` labels. */
export const itemOf = (list: string): string =>
    /(^| )item$/.test(list) ? list : `${list} item`.trim();
