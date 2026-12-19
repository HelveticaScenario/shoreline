import type { SourceSpan } from '../ast';

/** Separator between a top-level slot ID (`track:kick`) and a sub-slot facet key (`state`, `tr808.kick.tone`). */
export const FACET_SEPARATOR = '::';

export interface ParsedFacetId {
    readonly slotId: string;
    readonly facetKey: string | null;
}

export interface SlotFacet {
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
}

export type DirtyFacetKind = 'modified' | 'added' | 'removed' | 'structural';

export interface DirtySlotFacet extends SlotFacet {
    readonly kind: DirtyFacetKind;
}

export interface SlotFacetDiff {
    /** True when the whole slot (or its body expression) could not be aligned structurally. */
    readonly structural: boolean;
    readonly facets: readonly DirtySlotFacet[];
}

export interface SplicedSlotResult {
    /** True when at least one selected dirty facet was spliced onto `committedSource`. */
    readonly changed: boolean;
    /** Resulting `.sl` source for this slot (equals `committedSource` if `!changed`). */
    readonly sourceText: string;
    /** Facet IDs applied in this splice (may include whole `slotId` when fully applied). */
    readonly appliedFacetIds: readonly string[];
    /** Dirty facet IDs that remained unapplied after this splice. */
    readonly remainingFacetIds: readonly string[];
    /** True when the synthesized slot matches `liveSource` completely. */
    readonly fullyApplied: boolean;
}

/** Splits a claim ID into its top-level slot ID and optional sub-slot facet key. */
export function parseFacetId(claimId: string): ParsedFacetId {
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

/** True when `claimId` is a sub-slot facet under `slotId` (or equals `slotId`). */
export function belongsToSlot(claimId: string, slotId: string): boolean {
    return (
        claimId === slotId || claimId.startsWith(`${slotId}${FACET_SEPARATOR}`)
    );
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

/** True when two claim IDs overlap hierarchically and cannot be held simultaneously. */
export function facetsConflict(a: string, b: string): boolean {
    return facetCovers(a, b) || facetCovers(b, a);
}

/** Formats a facet key for compact UI display (e.g. `tr808.kick.tone` -> `tone`). */
export function formatFacetLabel(facetKey: string | null): string {
    if (!facetKey) {
        return 'track';
    }
    if (facetKey === 'state') {
        return 'mute/solo';
    }
    if (facetKey === 'routing') {
        return 'routing';
    }
    if (facetKey === 'body') {
        return 'body';
    }
    if (facetKey === 'delete') {
        return 'delete';
    }
    if (facetKey === 'base') {
        return 'source';
    }
    if (facetKey === 'tap') {
        return 'output';
    }
    if (facetKey.startsWith('order.')) {
        return `move .${facetKey.slice('order.'.length)}`;
    }
    const slashParts = facetKey.split('/');
    const tail = slashParts[slashParts.length - 1] ?? facetKey;
    if (tail.startsWith('order.')) {
        return `move .${tail.slice('order.'.length)}`;
    }
    if (tail === 'op' || tail.endsWith('.op')) {
        return 'mix/op';
    }
    const dotParts = tail.split('.');
    if (dotParts.length >= 2) {
        return dotParts.slice(-2).join('.');
    }
    return dotParts[0] ?? tail;
}

/** True when some claim in `selected` covers `facetId`. */
export function isFacetSelected(
    selected: ReadonlySet<string>,
    facetId: string,
): boolean {
    for (const claimId of selected) {
        if (facetCovers(claimId, facetId)) {
            return true;
        }
    }
    return false;
}
