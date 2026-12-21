import type { ModuleSchema } from '@modular/core';
import {
    diffSlotFacets,
    facetCovers,
    parseFacetId,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchDocumentTree,
    type SourceSpan,
} from '@shoreline/lang';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { HostClaimStore } from './hostClaims';
import {
    facetStates,
    reconcileDeletedSlots,
    reconcileSlotClaims,
    type FacetStates,
    type MutationClaimContext,
} from './hostFacetClaimReconcile';
import {
    classifyMutationSlots,
    recordEditStamps,
    resolveMutationStamps,
} from './hostFacetEditStamps';
import {
    isSlotBroken,
    isSlotValid,
    MAX_STAMPS_PER_BUFFER,
    parseTree,
    pruneStamps,
    resolveStamp,
    spansOverlap,
    ZERO_WIDTH_TOLERANCE,
    type BufferStampState,
    type EditStamp,
    type ResolvedStamp,
} from './hostFacetStamps';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';
import type { DocTextMutation } from './docTextMutation';

/**
 * Host-authoritative semantic-facet ownership tracker backed by Yjs
 * `RelativePosition` edit stamps.
 *
 * Every non-formatting Yjs delta appends a monotonic `{ seq, peerId, startRel, endRel }`
 * stamp anchored directly to the CRDT items. On each mutation (and on commit):
 * - Each slot whose canonical AST differs between `beforeText` and `afterText`
 *   is diffed against its committed source with `diffSlotFacets`.
 * - Each dirty facet the mutation changed (judged against the slot's last
 *   valid text) is attributed to the highest-`seq` stamp overlapping its span,
 *   surviving temporary syntax errors, concurrent multi-peer edits, and
 *   statement/offset shifts; a facet it left as it was keeps its owner. A
 *   stamp whose author disconnected or released it wins for nobody.
 * - Any `auto` claim whose facet matches committed audio (revert or Undo) is
 *   immediately pruned, and stamps on clean regions are garbage-collected.
 */
export class HostFacetTracker {
    private readonly buffers = new Map<string, BufferStampState>();
    /** Per buffer, each slot's dirty facets as of its last valid text. */
    private readonly lastFacets = new Map<string, Map<string, FacetStates>>();

    private readonly paramResolver: () => FacetParamResolver | undefined;

    constructor(getSchemas?: () => readonly ModuleSchema[] | undefined) {
        this.paramResolver = cachedFacetParamResolver(getSchemas);
    }

    private lastFacetsFor(normalizedPath: string): Map<string, FacetStates> {
        let memory = this.lastFacets.get(normalizedPath);
        if (!memory) {
            memory = new Map();
            this.lastFacets.set(normalizedPath, memory);
        }
        return memory;
    }

    private getOrCreateBuffer(normalizedPath: string): BufferStampState {
        let state = this.buffers.get(normalizedPath);
        if (!state) {
            state = {
                deletedBySlot: new Map(),
                lastTree: null,
                nextSeq: 0,
                stamps: [],
            };
            this.buffers.set(normalizedPath, state);
        }
        return state;
    }

    /** `text` of `normalizedPath` parsed, reusing the last mutation's tree. */
    treeOf(normalizedPath: string, text: string): PatchDocumentTree {
        const last = this.buffers.get(normalizedPath)?.lastTree;
        return last?.text === text ? last.tree : parseTree(text);
    }

    /**
     * Record Yjs edit stamps from a single mutation and reconcile semantic-facet
     * claims against `committedSources`. Returns `true` if `claims` changed.
     */
    handleMutation(
        mutation: DocTextMutation,
        authorPeerId: string | null,
        committedSources: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
    ): boolean {
        if (!committedSources) {
            return false;
        }
        const normalizedPath = mutation.filePath;
        const state = this.getOrCreateBuffer(normalizedPath);
        const paramResolver = this.paramResolver();

        const beforeTree =
            state.lastTree?.text === mutation.beforeText
                ? state.lastTree.tree
                : parseTree(mutation.beforeText);
        const afterTree = parseTree(mutation.afterText);
        state.lastTree = { text: mutation.afterText, tree: afterTree };
        const slots = classifyMutationSlots(
            beforeTree,
            afterTree,
            paramResolver,
        );
        const currentEditSpans = recordEditStamps(
            mutation,
            slots,
            state,
            authorPeerId,
        );
        const resolvedStamps = resolveMutationStamps(
            state,
            mutation.resolveRelPos,
            authorPeerId,
            slots.changedSlots,
        );

        const ctx: MutationClaimContext = {
            afterText: mutation.afterText,
            authorPeerId,
            beforeText: mutation.beforeText,
            beforeTree,
            changedSlotIds: slots.changedSlotIds,
            claims,
            committedSources,
            currentEditSpans,
            lastFacets: this.lastFacetsFor(normalizedPath),
            normalizedPath,
            paramResolver,
            resolvedStamps,
            retainedSpans: [...slots.brokenSpans],
            state,
        };
        let claimsChanged = false;
        for (const afterSlot of afterTree.slots) {
            if (isSlotValid(afterSlot) && reconcileSlotClaims(ctx, afterSlot)) {
                claimsChanged = true;
            }
        }
        if (
            slots.brokenSpans.length === 0 &&
            reconcileDeletedSlots(ctx, beforeTree, afterTree)
        ) {
            claimsChanged = true;
        }

        // Garbage-collect stamps on clean regions first, then enforce the buffer cap.
        pruneStamps(state, resolvedStamps, ctx.retainedSpans);
        if (state.stamps.length > MAX_STAMPS_PER_BUFFER) {
            state.stamps.splice(0, state.stamps.length - MAX_STAMPS_PER_BUFFER);
        }

        return claimsChanged;
    }

    /**
     * Hand the stamps inside an explicitly claimed slot/facet to its new
     * owner, or abandon them when the claim was released: they keep winning
     * their spans, so subsequent edits never undo explicit takeovers or
     * resurrect released claims.
     */
    onClaimOverridden(
        normalizedPath: string,
        claimId: string,
        ownerPeerId: string | null,
        liveSource: string | null,
        committedSources: ReadonlyMap<string, string> | null,
        resolveRelPos?: (relPos: Uint8Array) => number | null,
    ): void {
        const state = this.buffers.get(normalizedPath);
        if (!state) {
            return;
        }
        const { facetKey, slotId } = parseFacetId(claimId);
        if (facetKey === null || facetKey === 'delete') {
            state.deletedBySlot.delete(slotId);
        }
        if (state.stamps.length === 0 || !liveSource || !resolveRelPos) {
            return;
        }
        const liveTree = parseTree(liveSource);
        const liveSlot = liveTree.byId.get(slotId);
        if (!liveSlot) {
            return;
        }
        const clearSpans: SourceSpan[] = [];
        if (facetKey === null) {
            clearSpans.push(liveSlot.span);
        } else {
            const committedText = committedSources?.get(slotId);
            if (committedText !== undefined && isSlotValid(liveSlot)) {
                const diff = diffSlotFacets(
                    committedText,
                    liveSlot.sourceText,
                    slotId,
                    liveSlot.span.start,
                    this.paramResolver(),
                );
                for (const f of diff.facets) {
                    if (facetCovers(claimId, f.facetId)) {
                        clearSpans.push(f.span);
                    }
                }
            }
            if (clearSpans.length === 0) {
                clearSpans.push(liveSlot.span);
            }
        }
        const kept: EditStamp[] = [];
        for (const stamp of state.stamps) {
            const r = resolveStamp(stamp, resolveRelPos);
            if (!r) {
                continue;
            }
            // Only a zero-width facet reaches past its own edges, and never
            // past its slot's: an edit beside a slot belongs to its neighbour.
            const overridden =
                spansOverlap(
                    r.start,
                    r.end,
                    liveSlot.span.start,
                    liveSlot.span.end,
                    0,
                ) &&
                clearSpans.some((span) =>
                    spansOverlap(
                        r.start,
                        r.end,
                        span.start,
                        span.end,
                        span.start === span.end ? ZERO_WIDTH_TOLERANCE : 0,
                    ),
                );
            kept.push(overridden ? { ...stamp, peerId: ownerPeerId } : stamp);
        }
        state.stamps = kept;
    }

    /**
     * Refresh claims and garbage-collect stamps after playback commits new
     * slot snapshots. Returns `true` if any stale `auto` claims were pruned.
     */
    onPlaybackCommitted(
        normalizedPath: string,
        liveSource: string | null,
        committedSources: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
        resolveRelPos?: (relPos: Uint8Array) => number | null,
    ): boolean {
        const state = this.getOrCreateBuffer(normalizedPath);
        if (!committedSources) {
            state.stamps.length = 0;
            state.deletedBySlot.clear();
            this.lastFacets.delete(normalizedPath);
            return false;
        }
        for (const deletedId of [...state.deletedBySlot.keys()]) {
            if (!committedSources.has(deletedId)) {
                state.deletedBySlot.delete(deletedId);
            }
        }

        if (liveSource === null) {
            state.stamps.length = 0;
            return false;
        }
        const liveTree = parseTree(liveSource);
        const dirtyBySlot = new Map<string, readonly DirtySlotFacet[]>();
        const retainedSpans: SourceSpan[] = [];
        const lastFacets = this.lastFacetsFor(normalizedPath);

        for (const slot of liveTree.slots) {
            if (isSlotBroken(slot)) {
                retainedSpans.push(slot.span);
                continue;
            }
            if (!isSlotValid(slot)) {
                continue;
            }
            state.deletedBySlot.delete(slot.id);
            const committedText = committedSources.get(slot.id);
            if (committedText === undefined) {
                lastFacets.delete(slot.id);
                retainedSpans.push(slot.span);
                continue;
            }
            if (committedText === slot.sourceText) {
                lastFacets.set(slot.id, new Map());
                dirtyBySlot.set(slot.id, []);
                continue;
            }
            const facets = diffSlotFacets(
                committedText,
                slot.sourceText,
                slot.id,
                slot.span.start,
                this.paramResolver(),
            ).facets;
            dirtyBySlot.set(slot.id, facets);
            lastFacets.set(slot.id, facetStates(liveSource, facets));
            for (const f of facets) {
                retainedSpans.push(f.span);
            }
        }

        if (resolveRelPos) {
            const resolvedStamps: ResolvedStamp[] = [];
            const liveStamps: EditStamp[] = [];
            for (const stamp of state.stamps) {
                const resolved = resolveStamp(stamp, resolveRelPos);
                if (resolved) {
                    resolvedStamps.push(resolved);
                    liveStamps.push(stamp);
                }
            }
            state.stamps = liveStamps;
            pruneStamps(state, resolvedStamps, retainedSpans);
        } else if (retainedSpans.length === 0) {
            state.stamps.length = 0;
        }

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
            const dirtyFacets = dirtyBySlot.get(slotId) ?? [];
            return !dirtyFacets.some((f) => facetCovers(claimId, f.facetId));
        });
    }

    /** Abandons the peer's stamps, so nobody inherits its unfinished edits. */
    onPeerDisconnected(peerId: string): void {
        for (const state of this.buffers.values()) {
            state.stamps = state.stamps.map((s) =>
                s.peerId === peerId ? { ...s, peerId: null } : s,
            );
            for (const [slotId, owner] of [...state.deletedBySlot]) {
                if (owner === peerId) {
                    state.deletedBySlot.delete(slotId);
                }
            }
        }
    }

    clearAll(): void {
        this.buffers.clear();
        this.lastFacets.clear();
    }

    clearExcept(keepPath: string): void {
        for (const path of [...this.buffers.keys()]) {
            if (path !== keepPath) {
                this.buffers.delete(path);
            }
        }
        for (const path of [...this.lastFacets.keys()]) {
            if (path !== keepPath) {
                this.lastFacets.delete(path);
            }
        }
    }

    deletePath(normalized: string): void {
        deleteMapKeysUnder(this.buffers, normalized);
        deleteMapKeysUnder(this.lastFacets, normalized);
    }

    remapPath(oldNorm: string, newNorm: string): void {
        remapMapKeys(this.buffers, oldNorm, newNorm);
        remapMapKeys(this.lastFacets, oldNorm, newNorm);
    }
}
