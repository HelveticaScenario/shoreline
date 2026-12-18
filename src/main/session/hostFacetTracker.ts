import {
    belongsToSlot,
    buildPatchDocumentTree,
    diffSlotFacets,
    facetCovers,
    facetsConflict,
    isTrackSlotKind,
    makeFacetId,
    parseFacetId,
    parseShoreline,
    type DirtySlotFacet,
    type PatchDocumentTree,
    type PatchSlotNode,
} from '@shoreline/lang';
import type { HostClaimStore } from './hostClaims';
import { matchesOrUnder, remapPath } from './hostPlayback';
import type { DocTextMutation } from './workspaceDoc';

const MAX_BROKEN_EDITS_PER_BUFFER = 256;
const BROKEN_RECOVERY_EDGE_TOLERANCE = 2;

interface BrokenEditRecord {
    peerId: string;
    relPositions: Uint8Array[];
}

interface BufferFacetTrackingState {
    /** Last valid `sourceText` observed per claimable slot ID while playing. */
    lastValidBySlot: Map<string, string>;
    /** Chronological edits recorded while one or more slots in this buffer were syntax-broken. */
    brokenEdits: BrokenEditRecord[];
}

function isClaimableSlot(slot: PatchSlotNode): boolean {
    return (
        isTrackSlotKind(slot.kind) ||
        slot.kind === 'const' ||
        slot.kind === 'statement' ||
        slot.kind === 'globalSetting' ||
        slot.kind === 'globalCall'
    );
}

function isSlotValid(slot: PatchSlotNode | undefined): slot is PatchSlotNode {
    return Boolean(
        slot &&
        isClaimableSlot(slot) &&
        !slot.broken &&
        slot.validity !== 'syntax_error',
    );
}

function isSlotBroken(slot: PatchSlotNode): boolean {
    return (
        slot.kind === 'broken' ||
        Boolean(slot.broken) ||
        slot.validity === 'syntax_error'
    );
}

function parseTree(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}

function matchFacetForOffset(
    facets: readonly DirtySlotFacet[],
    offset: number,
): DirtySlotFacet | null {
    // 1. Narrowest dirty facet whose span strictly contains `offset`.
    let best: DirtySlotFacet | null = null;
    let bestLen = Number.POSITIVE_INFINITY;
    for (const f of facets) {
        if (offset >= f.span.start && offset <= f.span.end) {
            const len = f.span.end - f.span.start;
            if (len < bestLen) {
                bestLen = len;
                best = f;
            }
        }
    }
    if (best) {
        return best;
    }

    // 2. Small edge tolerance (e.g. deletion right next to a value or paren).
    let nearest: DirtySlotFacet | null = null;
    let nearestDist = BROKEN_RECOVERY_EDGE_TOLERANCE;
    for (const f of facets) {
        const dist =
            offset < f.span.start
                ? f.span.start - offset
                : offset > f.span.end
                  ? offset - f.span.end
                  : 0;
        if (dist <= nearestDist) {
            nearestDist = dist;
            nearest = f;
        }
    }
    return nearest;
}

/**
 * Host-authoritative semantic-facet ownership tracker.
 *
 * Processes every Yjs text mutation on the Host in strict total order:
 * - Diffs `beforeSlot` vs `afterSlot` for each edited slot so concurrent edits
 *   to disjoint facets on the same track (e.g. `crossFm` vs `.reverb`) NEVER
 *   collide or steal each other's ownership.
 * - Preserves chronological `Y.RelativePosition` edit anchors across temporary
 *   syntax-broken states (e.g. while one peer is mid-Backspace on `crossFm:,`)
 *   so every peer's edit is accurately attributed the instant valid syntax returns.
 * - Enforces last-editor-wins on every facet and immediately auto-releases any
 *   `auto` claim whose facet reverts back to matching committed audio.
 */
export class HostFacetTracker {
    private readonly buffers = new Map<string, BufferFacetTrackingState>();

    private getOrCreateBuffer(
        normalizedPath: string,
    ): BufferFacetTrackingState {
        let state = this.buffers.get(normalizedPath);
        if (!state) {
            state = {
                brokenEdits: [],
                lastValidBySlot: new Map(),
            };
            this.buffers.set(normalizedPath, state);
        }
        return state;
    }

    /**
     * Attribute all semantic-facet changes introduced by a single Yjs mutation
     * on `normalizedPath`. Returns `true` if `claims` changed.
     */
    handleMutation(
        mutation: DocTextMutation,
        authorPeerId: string | null,
        committedSources: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
    ): boolean {
        if (!committedSources || committedSources.size === 0) {
            return false;
        }
        const normalizedPath = mutation.filePath;
        const state = this.getOrCreateBuffer(normalizedPath);
        const beforeTree = parseTree(mutation.beforeText);
        const afterTree = parseTree(mutation.afterText);

        // Ensure `lastValidBySlot` is seeded from committed / beforeTree for any
        // slot we have not seen yet.
        for (const [slotId, src] of committedSources) {
            if (!state.lastValidBySlot.has(slotId)) {
                state.lastValidBySlot.set(slotId, src);
            }
        }
        for (const slot of beforeTree.slots) {
            if (isSlotValid(slot) && !state.lastValidBySlot.has(slot.id)) {
                state.lastValidBySlot.set(slot.id, slot.sourceText);
            }
        }

        const relPositions = mutation.editedPositions.map((p) => p.relPos);
        const appendBrokenEdit = (): void => {
            if (!authorPeerId || relPositions.length === 0) {
                return;
            }
            state.brokenEdits.push({
                peerId: authorPeerId,
                relPositions,
            });
            if (state.brokenEdits.length > MAX_BROKEN_EDITS_PER_BUFFER) {
                state.brokenEdits.splice(
                    0,
                    state.brokenEdits.length - MAX_BROKEN_EDITS_PER_BUFFER,
                );
            }
        };

        let claimsChanged = false;
        let recordedBrokenEditThisMutation = false;

        // Track whether any slot in the live document is currently syntax-broken.
        let hasBrokenOrMissingSlot = false;
        for (const slot of afterTree.slots) {
            if (
                slot.kind === 'broken' ||
                slot.broken ||
                slot.validity === 'syntax_error'
            ) {
                hasBrokenOrMissingSlot = true;
                break;
            }
        }

        const claimFacetWithSplit = (
            targetFacetId: string,
            ownerPeerId: string,
            committedDirtyFacets: readonly DirtySlotFacet[],
        ): void => {
            const snapshot = claims.getSnapshot()[normalizedPath];
            const preservedSiblings: Array<{
                facetId: string;
                peerId: string;
                mode: 'auto' | 'explicit';
            }> = [];
            if (snapshot) {
                for (const rec of Object.values(snapshot)) {
                    if (
                        rec.slotId !== targetFacetId &&
                        facetCovers(rec.slotId, targetFacetId)
                    ) {
                        for (const cf of committedDirtyFacets) {
                            if (
                                facetCovers(rec.slotId, cf.facetId) &&
                                !facetsConflict(cf.facetId, targetFacetId)
                            ) {
                                preservedSiblings.push({
                                    facetId: cf.facetId,
                                    mode: rec.mode,
                                    peerId: rec.peerId,
                                });
                            }
                        }
                    }
                }
            }

            const res = claims.claim(
                normalizedPath,
                targetFacetId,
                ownerPeerId,
                'auto',
                true,
            );
            if (res.changed) {
                claimsChanged = true;
            }

            for (const sib of preservedSiblings) {
                const sibRes = claims.claim(
                    normalizedPath,
                    sib.facetId,
                    sib.peerId,
                    sib.mode,
                    false,
                );
                if (sibRes.changed) {
                    claimsChanged = true;
                }
            }
        };

        for (const afterSlot of afterTree.slots) {
            if (!isSlotValid(afterSlot)) {
                continue;
            }
            const slotId = afterSlot.id;
            const committedText = committedSources.get(slotId);
            const beforeSlot = beforeTree.byId.get(slotId);
            const beforeValid = isSlotValid(beforeSlot);
            const prevValidText = state.lastValidBySlot.get(slotId);

            // Brand-new slot added while playing (not yet committed)
            if (committedText === undefined) {
                const changed =
                    !beforeValid ||
                    beforeSlot.sourceText !== afterSlot.sourceText;
                if (changed && authorPeerId) {
                    const res = claims.claim(
                        normalizedPath,
                        slotId,
                        authorPeerId,
                        'auto',
                        true,
                    );
                    if (res.changed) {
                        claimsChanged = true;
                    }
                }
                state.lastValidBySlot.set(slotId, afterSlot.sourceText);
                continue;
            }

            // Existing committed slot: unchanged valid -> valid
            if (beforeValid && beforeSlot.sourceText === afterSlot.sourceText) {
                state.lastValidBySlot.set(slotId, afterSlot.sourceText);
                continue;
            }

            const committedDiff = diffSlotFacets(
                committedText,
                afterSlot.sourceText,
                slotId,
                afterSlot.span.start,
            );

            if (beforeValid) {
                // Fast path: slot was valid both before and after this mutation.
                // Diffing `beforeSlot` vs `afterSlot` isolates the EXACT facets
                // touched by this single peer's edit.
                const stepDiff = diffSlotFacets(
                    beforeSlot.sourceText,
                    afterSlot.sourceText,
                    slotId,
                    afterSlot.span.start,
                );
                if (authorPeerId && stepDiff.facets.length > 0) {
                    for (const stepFacet of stepDiff.facets) {
                        for (const dirtyFacet of committedDiff.facets) {
                            if (
                                facetsConflict(
                                    dirtyFacet.facetId,
                                    stepFacet.facetId,
                                )
                            ) {
                                claimFacetWithSplit(
                                    dirtyFacet.facetId,
                                    authorPeerId,
                                    committedDiff.facets,
                                );
                            }
                        }
                    }
                }
            } else {
                // Recovery path: slot just became valid after being syntax-broken
                // or temporarily unparseable. Replay chronological RelativePositions
                // against `recoveryDiff` so every peer who edited a distinct facet
                // while broken gets their exact facet.
                if (!recordedBrokenEditThisMutation) {
                    appendBrokenEdit();
                    recordedBrokenEditThisMutation = true;
                }
                const recoveryBase = prevValidText ?? committedText;
                const recoveryDiff = diffSlotFacets(
                    recoveryBase,
                    afterSlot.sourceText,
                    slotId,
                    afterSlot.span.start,
                );

                const ownerByFacet = new Map<string, string>();
                for (const rec of state.brokenEdits) {
                    for (const relPos of rec.relPositions) {
                        const offset = mutation.resolveRelPos(relPos);
                        if (
                            offset === null ||
                            offset <
                                afterSlot.span.start -
                                    BROKEN_RECOVERY_EDGE_TOLERANCE ||
                            offset >
                                afterSlot.span.end +
                                    BROKEN_RECOVERY_EDGE_TOLERANCE
                        ) {
                            continue;
                        }
                        const matched = matchFacetForOffset(
                            recoveryDiff.facets,
                            offset,
                        );
                        if (matched) {
                            ownerByFacet.set(matched.facetId, rec.peerId);
                        }
                    }
                }

                for (const rf of recoveryDiff.facets) {
                    const resolvedOwner =
                        ownerByFacet.get(rf.facetId) ?? authorPeerId;
                    if (!resolvedOwner) {
                        continue;
                    }
                    for (const dirtyFacet of committedDiff.facets) {
                        if (facetsConflict(dirtyFacet.facetId, rf.facetId)) {
                            claimFacetWithSplit(
                                dirtyFacet.facetId,
                                resolvedOwner,
                                committedDiff.facets,
                            );
                        }
                    }
                }
            }

            // Immediately release any `auto` claim on this slot that reverted to
            // matching committed audio (even if reverted by another peer or Undo),
            // including any stale `::delete` claim if the slot was restored.
            const pruned = claims.pruneCleanAutoClaims(
                normalizedPath,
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

            state.lastValidBySlot.set(slotId, afterSlot.sourceText);
        }

        if (hasBrokenOrMissingSlot) {
            if (!recordedBrokenEditThisMutation) {
                appendBrokenEdit();
            }
        } else {
            state.brokenEdits.length = 0;
            const liveSlotIds = new Set(
                afterTree.slots
                    .filter((s) => isClaimableSlot(s))
                    .map((s) => s.id),
            );
            for (const trackedSlotId of [...state.lastValidBySlot.keys()]) {
                if (!liveSlotIds.has(trackedSlotId)) {
                    state.lastValidBySlot.delete(trackedSlotId);
                }
            }
            // Claim `slotId::delete` for any committed slot cleanly removed from
            // the live document (so deleting a track is owned and selectively applied).
            for (const committedSlotId of committedSources.keys()) {
                if (liveSlotIds.has(committedSlotId)) {
                    continue;
                }
                const wasPresent = beforeTree.byId.has(committedSlotId);
                const deleteClaimId = makeFacetId(committedSlotId, 'delete');
                if (wasPresent && authorPeerId) {
                    // Release stale sub-facet edits on the deleted slot before claiming `::delete`.
                    const clearedSubs = claims.pruneCleanAutoClaims(
                        normalizedPath,
                        (claimId) =>
                            belongsToSlot(claimId, committedSlotId) &&
                            claimId !== deleteClaimId,
                    );
                    if (clearedSubs) {
                        claimsChanged = true;
                    }
                    const res = claims.claim(
                        normalizedPath,
                        deleteClaimId,
                        authorPeerId,
                        'auto',
                        true,
                    );
                    if (res.changed) {
                        claimsChanged = true;
                    }
                }
            }
            // Prune `auto` claims for brand-new uncommitted slots that were completely deleted.
            const prunedDeleted = claims.pruneCleanAutoClaims(
                normalizedPath,
                (claimId) => {
                    const { slotId } = parseFacetId(claimId);
                    return (
                        !committedSources.has(slotId) &&
                        !liveSlotIds.has(slotId)
                    );
                },
            );
            if (prunedDeleted) {
                claimsChanged = true;
            }
        }

        return claimsChanged;
    }

    /**
     * Synchronize baseline valid slot sources after a playback run commits on
     * `normalizedPath` and prune any `auto` claims that now match committed audio.
     */
    onPlaybackCommitted(
        normalizedPath: string,
        liveSource: string | null,
        committedSources: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
    ): boolean {
        if (!committedSources || committedSources.size === 0) {
            return false;
        }
        const state = this.getOrCreateBuffer(normalizedPath);
        const liveTree = liveSource !== null ? parseTree(liveSource) : null;

        if (liveTree) {
            let hasBroken = false;
            for (const slot of liveTree.slots) {
                if (isSlotValid(slot)) {
                    state.lastValidBySlot.set(slot.id, slot.sourceText);
                } else if (isSlotBroken(slot)) {
                    hasBroken = true;
                }
            }
            if (!hasBroken) {
                state.brokenEdits.length = 0;
            }
        }
        for (const [slotId, src] of committedSources) {
            if (!state.lastValidBySlot.has(slotId)) {
                state.lastValidBySlot.set(slotId, src);
            }
        }

        if (!liveTree) {
            return false;
        }
        const dirtyBySlot = new Map<string, readonly string[]>();
        return claims.pruneCleanAutoClaims(normalizedPath, (claimId) => {
            const { facetKey, slotId } = parseFacetId(claimId);
            const liveSlot = liveTree.byId.get(slotId);
            const committedText = committedSources.get(slotId);
            if (committedText === undefined && !liveSlot) {
                return true;
            }
            if (facetKey === 'delete') {
                return Boolean(liveSlot);
            }
            if (!isSlotValid(liveSlot) || committedText === undefined) {
                return false;
            }
            let dirtyFacets = dirtyBySlot.get(slotId);
            if (!dirtyFacets) {
                dirtyFacets = diffSlotFacets(
                    committedText,
                    liveSlot.sourceText,
                    slotId,
                ).facets.map((f) => f.facetId);
                dirtyBySlot.set(slotId, dirtyFacets);
            }
            return !dirtyFacets.some((fid) => facetCovers(claimId, fid));
        });
    }

    onPeerDisconnected(peerId: string): void {
        for (const state of this.buffers.values()) {
            if (state.brokenEdits.length === 0) {
                continue;
            }
            for (let i = state.brokenEdits.length - 1; i >= 0; i--) {
                if (state.brokenEdits[i].peerId === peerId) {
                    state.brokenEdits.splice(i, 1);
                }
            }
        }
    }

    clearAll(): void {
        this.buffers.clear();
    }

    deletePath(normalized: string): void {
        for (const path of [...this.buffers.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.buffers.delete(path);
            }
        }
    }

    remapPath(oldNorm: string, newNorm: string): void {
        const next = new Map<string, BufferFacetTrackingState>();
        let changed = false;
        for (const [path, state] of this.buffers) {
            const remapped = remapPath(path, oldNorm, newNorm);
            if (remapped !== path) {
                changed = true;
            }
            next.set(remapped, state);
        }
        if (changed) {
            this.buffers.clear();
            for (const [path, state] of next) {
                this.buffers.set(path, state);
            }
        }
    }
}
