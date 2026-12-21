import {
    belongsToSlot,
    diffSlotFacets,
    facetCovers,
    makeFacetId,
    parseFacetId,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { HostClaimStore } from './hostClaims';
import type { EditSpan } from './hostFacetEditStamps';
import {
    isClaimableSlot,
    isSlotValid,
    ownerForSpan,
    spansOverlap,
    ZERO_WIDTH_TOLERANCE,
    type BufferStampState,
    type ResolvedStamp,
} from './hostFacetStamps';

/** State one mutation's claim reconciliation reads and accumulates into. */
export interface MutationClaimContext {
    normalizedPath: string;
    state: BufferStampState;
    claims: HostClaimStore;
    authorPeerId: string | null;
    /** The buffer before the mutation, and its slots. */
    beforeText: string;
    beforeTree: PatchDocumentTree;
    afterText: string;
    /** Each slot's dirty facets as of its last valid text; updated here. */
    lastFacets: Map<string, FacetStates>;
    committedSources: ReadonlyMap<string, string>;
    resolvedStamps: readonly ResolvedStamp[];
    currentEditSpans: readonly EditSpan[];
    changedSlotIds: ReadonlySet<string>;
    /** Spans whose stamps survive garbage collection; appended to. */
    retainedSpans: SourceSpan[];
    paramResolver: FacetParamResolver | undefined;
}

function pruneSlotAutoClaims(
    ctx: MutationClaimContext,
    slotId: string,
): boolean {
    return ctx.claims.pruneCleanAutoClaims(ctx.normalizedPath, (claimId) =>
        belongsToSlot(claimId, slotId),
    );
}

function claimAuto(
    ctx: MutationClaimContext,
    claimId: string,
    ownerPeerId: string,
): boolean {
    return ctx.claims.claim(
        ctx.normalizedPath,
        claimId,
        ownerPeerId,
        'auto',
        true,
    ).changed;
}

/** Reconcile claims for one valid slot of the post-mutation tree. */
export function reconcileSlotClaims(
    ctx: MutationClaimContext,
    afterSlot: PatchSlotNode,
): boolean {
    const slotId = afterSlot.id;
    const slotChanged = ctx.changedSlotIds.has(slotId);
    ctx.state.deletedBySlot.delete(slotId);
    const committedText = ctx.committedSources.get(slotId);

    // A slot added since the last commit is dirty as a whole.
    if (committedText === undefined) {
        ctx.lastFacets.delete(slotId);
        ctx.retainedSpans.push(afterSlot.span);
        if (!slotChanged) {
            return false;
        }
        const winner = ownerForSpan(
            ctx.resolvedStamps,
            afterSlot.span,
            afterSlot.span,
        );
        const touchedSlot = ctx.currentEditSpans.some((r) =>
            spansOverlap(
                r.start,
                r.end,
                afterSlot.span.start,
                afterSlot.span.end,
                r.isDelete ? ZERO_WIDTH_TOLERANCE : 0,
            ),
        );
        const ownerPeerId = winner
            ? winner.peerId
            : touchedSlot
              ? ctx.authorPeerId
              : null;
        return ownerPeerId ? claimAuto(ctx, slotId, ownerPeerId) : false;
    }

    // A committed slot whose text matches its committed text is clean.
    if (committedText === afterSlot.sourceText) {
        ctx.lastFacets.set(slotId, new Map());
        return slotChanged && pruneSlotAutoClaims(ctx, slotId);
    }

    const committedDiff = diffSlotFacets(
        committedText,
        afterSlot.sourceText,
        slotId,
        afterSlot.span.start,
        ctx.paramResolver,
    );

    if (committedDiff.facets.length === 0) {
        ctx.lastFacets.set(slotId, new Map());
        return slotChanged && pruneSlotAutoClaims(ctx, slotId);
    }

    for (const dirtyFacet of committedDiff.facets) {
        ctx.retainedSpans.push(dirtyFacet.span);
    }

    // Never mutate claims for slots untouched by this mutation (prevents
    // resurrecting released claims or stealing disconnected peers' work).
    if (!slotChanged) {
        ctx.lastFacets.set(
            slotId,
            facetStates(ctx.afterText, committedDiff.facets),
        );
        return false;
    }

    let claimsChanged = claimDirtyFacets(ctx, afterSlot, committedDiff.facets);
    ctx.lastFacets.set(
        slotId,
        facetStates(ctx.afterText, committedDiff.facets),
    );

    // Immediately release any `auto` claim on this slot that reverted
    // back to matching committed audio (or stale `::delete` after Undo).
    const pruned = ctx.claims.pruneCleanAutoClaims(
        ctx.normalizedPath,
        (claimId) => {
            if (!belongsToSlot(claimId, slotId)) {
                return false;
            }
            return !committedDiff.facets.some((f) =>
                facetCovers(claimId, f.facetId),
            );
        },
    );
    if (pruned) {
        claimsChanged = true;
    }
    return claimsChanged;
}

/** Dirty facets by id, each as its kind and live text. */
export type FacetStates = ReadonlyMap<string, string>;

function facetState(text: string, facet: DirtySlotFacet): string {
    return `${facet.kind}\0${text.slice(facet.span.start, facet.span.end)}`;
}

export function facetStates(
    text: string,
    facets: readonly DirtySlotFacet[],
): FacetStates {
    return new Map(facets.map((f) => [f.facetId, facetState(text, f)]));
}

/**
 * The dirty facets of `slotId` before the mutation: from its text then, or
 * from its last valid text while it was broken.
 */
function dirtyFacetsBefore(
    ctx: MutationClaimContext,
    slotId: string,
): FacetStates | null {
    const beforeSlot = ctx.beforeTree.byId.get(slotId);
    const committedText = ctx.committedSources.get(slotId);
    if (committedText === undefined) {
        return null;
    }
    if (!isSlotValid(beforeSlot)) {
        return ctx.lastFacets.get(slotId) ?? null;
    }
    const { facets } = diffSlotFacets(
        committedText,
        beforeSlot.sourceText,
        slotId,
        beforeSlot.span.start,
        ctx.paramResolver,
    );
    return facetStates(ctx.beforeText, facets);
}

/**
 * Who edited the text that took a removed facet's place. A step deleted from
 * its end passes through shorter names (`.lpf(800)`, `.lp`), each an added
 * facet that holds the edits which removed the committed one.
 */
function replacementOwner(
    ctx: MutationClaimContext,
    afterSlot: PatchSlotNode,
    removed: DirtySlotFacet,
    facets: readonly DirtySlotFacet[],
): ResolvedStamp | null {
    if (removed.kind !== 'removed') {
        return null;
    }
    const replacement = facets.find(
        (f) => f.kind === 'added' && f.span.start === removed.span.end,
    );
    return replacement
        ? ownerForSpan(
              ctx.resolvedStamps,
              replacement.span,
              afterSlot.span,
              true,
          )
        : null;
}

/** Determine and apply the winning owner for every dirty facet of a changed slot. */
function claimDirtyFacets(
    ctx: MutationClaimContext,
    afterSlot: PatchSlotNode,
    facets: readonly DirtySlotFacet[],
): boolean {
    const existingClaimFor = (facetId: string) => {
        const existingBufClaims = ctx.claims.getBufferClaims(
            ctx.normalizedPath,
        );
        if (!existingBufClaims) {
            return null;
        }
        const exact = existingBufClaims.get(facetId);
        if (exact) {
            return exact;
        }
        for (const rec of existingBufClaims.values()) {
            if (facetCovers(rec.slotId, facetId)) {
                return rec;
            }
        }
        return null;
    };
    const existingOwnerFor = (facetId: string): string | null =>
        existingClaimFor(facetId)?.peerId ?? null;

    const before = dirtyFacetsBefore(ctx, afterSlot.id);
    const desiredFacets: Array<{
        facet: DirtySlotFacet;
        ownerPeerId: string;
    }> = [];
    const abandoned = new Set<string>();
    for (const dirtyFacet of facets) {
        // A facet this mutation left as it was keeps its owner, or none.
        if (
            before?.get(dirtyFacet.facetId) ===
            facetState(ctx.afterText, dirtyFacet)
        ) {
            const keptOwner = existingOwnerFor(dirtyFacet.facetId);
            if (keptOwner) {
                desiredFacets.push({
                    facet: dirtyFacet,
                    ownerPeerId: keptOwner,
                });
            }
            continue;
        }
        const stampWinner =
            ownerForSpan(
                ctx.resolvedStamps,
                dirtyFacet.span,
                afterSlot.span,
                dirtyFacet.kind === 'removed',
            ) ?? replacementOwner(ctx, afterSlot, dirtyFacet, facets);
        const touchedFacet = ctx.currentEditSpans.some((r) =>
            spansOverlap(
                r.start,
                r.end,
                dirtyFacet.span.start,
                dirtyFacet.span.end,
                r.isDelete || dirtyFacet.span.start === dirtyFacet.span.end
                    ? ZERO_WIDTH_TOLERANCE
                    : 0,
            ),
        );
        // An abandoned stamp still wins its span, so nobody inherits it.
        const ownerPeerId = stampWinner
            ? stampWinner.peerId
            : (existingOwnerFor(dirtyFacet.facetId) ??
              (touchedFacet ? ctx.authorPeerId : null));
        if (ownerPeerId) {
            desiredFacets.push({ facet: dirtyFacet, ownerPeerId });
        } else if (stampWinner) {
            abandoned.add(dirtyFacet.facetId);
        }
    }

    // Apply facets whose owner differs from an existing covering claim
    // first (so splitting an explicit whole-slot claim happens before
    // re-claiming the original owner's dirty sibling facets).
    const splitFirst = [
        ...desiredFacets.filter(
            ({ facet, ownerPeerId }) =>
                existingOwnerFor(facet.facetId) !== ownerPeerId,
        ),
        ...desiredFacets.filter(
            ({ facet, ownerPeerId }) =>
                existingOwnerFor(facet.facetId) === ownerPeerId,
        ),
    ];
    let claimsChanged = false;
    for (const { facet, ownerPeerId } of splitFirst) {
        if (claimAuto(ctx, facet.facetId, ownerPeerId)) {
            claimsChanged = true;
        }
    }
    // An abandoned facet leaves the claim covering it, splitting a
    // whole-slot claim into claims on its owner's other facets.
    for (const facetId of abandoned) {
        const covering = existingClaimFor(facetId);
        if (
            covering &&
            ctx.claims.release(
                ctx.normalizedPath,
                covering.slotId,
                covering.peerId,
            )
        ) {
            claimsChanged = true;
            for (const { facet, ownerPeerId } of desiredFacets) {
                if (ownerPeerId === covering.peerId) {
                    claimAuto(ctx, facet.facetId, ownerPeerId);
                }
            }
        }
    }
    return claimsChanged;
}

/**
 * Handle cleanly deleted committed slots and deleted brand-new slots. Only
 * valid when no syntax-broken region is obscuring slot boundaries.
 */
export function reconcileDeletedSlots(
    ctx: MutationClaimContext,
    beforeTree: PatchDocumentTree,
    afterTree: PatchDocumentTree,
): boolean {
    let claimsChanged = false;
    const liveSlotIds = new Set(
        afterTree.slots.filter((s) => isClaimableSlot(s)).map((s) => s.id),
    );
    const beforeSlotIds = new Set(
        beforeTree.slots.filter((s) => isClaimableSlot(s)).map((s) => s.id),
    );
    for (const committedSlotId of ctx.committedSources.keys()) {
        if (liveSlotIds.has(committedSlotId)) {
            continue;
        }
        const deleteClaimId = makeFacetId(committedSlotId, 'delete');
        const deletedInThisMutation = beforeSlotIds.has(committedSlotId);
        const ownerPeerId =
            (deletedInThisMutation ? ctx.authorPeerId : null) ??
            ctx.state.deletedBySlot.get(committedSlotId) ??
            null;
        if (ownerPeerId && deletedInThisMutation) {
            ctx.state.deletedBySlot.set(committedSlotId, ownerPeerId);
            const clearedSubs = ctx.claims.pruneCleanAutoClaims(
                ctx.normalizedPath,
                (claimId) =>
                    belongsToSlot(claimId, committedSlotId) &&
                    claimId !== deleteClaimId,
            );
            if (clearedSubs) {
                claimsChanged = true;
            }
            if (claimAuto(ctx, deleteClaimId, ownerPeerId)) {
                claimsChanged = true;
            }
        }
    }
    // Prune `auto` claims for brand-new uncommitted slots that were deleted.
    const prunedDeleted = ctx.claims.pruneCleanAutoClaims(
        ctx.normalizedPath,
        (claimId) => {
            const { slotId } = parseFacetId(claimId);
            return (
                !liveSlotIds.has(slotId) && !ctx.committedSources.has(slotId)
            );
        },
    );
    if (prunedDeleted) {
        claimsChanged = true;
    }
    return claimsChanged;
}
