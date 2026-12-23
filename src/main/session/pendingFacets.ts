import {
    facetCovers,
    facetsConflict,
    makeFacetId,
    type DirtySlotFacet,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { SlotOwners } from './hostClaims';
import type { EditLog, LogRange } from './hostEditLog';
import { isSlotValid } from './hostSlotTree';
import type { TakenOut } from './takenOutFacets';

/** A pending facet as last seen, and who edited it, or null for nobody. */
export interface PendingFacet {
    /** Its kind and live text, which tell whether an edit changed it. */
    readonly state: string;
    readonly owner: string | null;
    /** `DirtySlotFacet.order`, for the order of a chain's steps. */
    readonly order?: readonly number[];
}

/** A slot's pending facets by id; one entry under its own id when it is new. */
export type PendingFacets = ReadonlyMap<string, PendingFacet>;

export interface BufferEdits {
    log: EditLog;
    /** The tree of the log's text. */
    tree: PatchDocumentTree;
    /**
     * Each slot's pending facets as of when it last parsed. A slot that is
     * gone keeps them, so undoing its deletion gives them back.
     */
    readonly pending: Map<string, PendingFacets>;
    /** Where each slot last was. */
    readonly ranges: Map<string, LogRange>;
    /** Who deleted each slot that is gone, played or, until a run lands, not. */
    readonly deletedBy: Map<string, string | null>;
    /** Per slot, what performers took out of it and have not put back. */
    readonly takenOut: Map<string, TakenOut[]>;
}

/** What one edit is judged against. */
export interface EditContext {
    readonly buffer: BufferEdits;
    readonly author: string | null;
    readonly before: PatchDocumentTree;
}

export const NO_OWNERS: SlotOwners = new Map();

export function ownersOf(pending: PendingFacets): SlotOwners {
    const owners = new Map<string, string>();
    for (const [id, { owner }] of pending) {
        if (owner !== null) {
            owners.set(id, owner);
        }
    }
    return owners;
}

export function deletionOf(
    { deletedBy }: BufferEdits,
    slotId: string,
): SlotOwners {
    const owner = deletedBy.get(slotId);
    return new Map(owner ? [[makeFacetId(slotId, 'delete'), owner]] : []);
}

/**
 * A removed facet has no text: its span is a gap other removed ones can share.
 * Nor has an order, whose span holds other facets.
 */
export function facetState(
    source: string,
    { kind, order, span }: DirtySlotFacet,
): string {
    return kind === 'removed' || order
        ? kind
        : `${kind}\0${source.slice(span.start, span.end)}`;
}

/**
 * Whether going from the step order `old` to `next` moved no step: those in
 * both keep their order, and one only `next` has is in its committed place.
 */
function movesNothing(
    old: readonly number[],
    next: readonly number[],
): boolean {
    return next.every((b, i) =>
        next.slice(0, i).every((a) => {
            const [atA, atB] = [old.indexOf(a), old.indexOf(b)];
            return atA === -1 || atB === -1 ? a < b : atA < atB;
        }),
    );
}

/** Whether a facet is what it was when it was `last` seen. */
export function isSameFacet(
    last: PendingFacet,
    { order, state }: Pick<PendingFacet, 'order' | 'state'>,
): boolean {
    return order && last.order
        ? movesNothing(last.order, order)
        : last.state === state;
}

/**
 * The owner of a replaced step that a move of its neighbours split into a
 * removed and an added one: the replacement in `pending` that `states` no
 * longer has as one.
 */
export function splitOwner(
    pending: PendingFacets | undefined,
    states: ReadonlyMap<string, string>,
): string | null | undefined {
    for (const [id, { order, owner, state }] of pending ?? []) {
        if (
            !order &&
            state.startsWith('modified') &&
            !states.get(id)?.startsWith('modified')
        ) {
            return owner;
        }
    }
    return undefined;
}

/** A facet's ID with its numbers left out, which its neighbours can change. */
export const unnumbered = (facetId: string) => facetId.replace(/\d+/g, '#');

/**
 * The pending facet in `state` that `id` held under another number: adding or
 * removing an element renumbers those after it.
 */
export function renumberedFacet(
    pending: PendingFacets | undefined,
    states: ReadonlyMap<string, string>,
    id: string,
): PendingFacet | undefined {
    const state = states.get(id);
    for (const [oldId, facet] of pending ?? []) {
        if (
            facet.state === state &&
            states.get(oldId) !== state &&
            unnumbered(oldId) === unnumbered(id)
        ) {
            return facet;
        }
    }
    return undefined;
}

/** The owner of a pending facet that held `facetId`, or part of it. */
export function coveringOwner(
    pending: PendingFacets | undefined,
    facetId: string,
): string | null | undefined {
    for (const [id, { owner }] of pending ?? []) {
        if (facetCovers(id, facetId)) {
            return owner;
        }
    }
    return undefined;
}

/** Who made `facet` what it is, given that the edit or a break before it did. */
export function editorOfFacet(
    { author, before, buffer }: EditContext,
    slot: PatchSlotNode,
    facet: DirtySlotFacet,
    facets: readonly DirtySlotFacet[],
    old: PendingFacets | undefined,
): string | null {
    const parsedBefore = isSlotValid(before.byId.get(slot.id));
    if (parsedBefore) {
        const regrouped = [...(old?.keys() ?? [])].some(
            (id) => id !== facet.facetId && facetsConflict(id, facet.facetId),
        );
        if (facet.kind === 'removed' || !regrouped) {
            return author;
        }
    }
    const editor =
        facet.kind === 'removed'
            ? buffer.log.removerOf(
                  facet.label,
                  spanWithReplacement(facet, facets),
              )
            : buffer.log.editorOf(facet.span);
    if (editor !== undefined) {
        return editor;
    }
    const covering = coveringOwner(old, facet.facetId);
    return covering === undefined ? author : covering;
}

/**
 * The span of a removed step and of the one that took its place: a name
 * deleted from its end passes through shorter ones, each an added step.
 */
function spanWithReplacement(
    removed: DirtySlotFacet,
    facets: readonly DirtySlotFacet[],
): SourceSpan {
    const { end, start } = removed.span;
    const replacement = facets.find(
        (f) => f.kind === 'added' && f.span.start === end,
    );
    return { end: replacement?.span.end ?? end, start };
}
