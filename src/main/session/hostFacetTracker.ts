import type { ModuleSchema } from '@modular/core';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    createFacetParamResolver,
    diffSlotFacets,
    facetCovers,
    isTrackSlotKind,
    makeFacetId,
    parseFacetId,
    parseShoreline,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { HostClaimStore } from './hostClaims';
import { matchesOrUnder, remapPath } from './hostPlayback';
import type { DocTextMutation } from './workspaceDoc';

const MAX_STAMPS_PER_BUFFER = 1024;
const ZERO_WIDTH_TOLERANCE = 2;

interface EditStamp {
    seq: number;
    peerId: string;
    startRel: Uint8Array;
    endRel: Uint8Array;
    isDelete: boolean;
}

interface ResolvedStamp {
    seq: number;
    peerId: string;
    start: number;
    end: number;
    isDelete: boolean;
}

interface BufferStampState {
    nextSeq: number;
    stamps: EditStamp[];
    /** Last peer who cleanly deleted a committed slot (cleared if restored or committed). */
    deletedBySlot: Map<string, string>;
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

function spansOverlap(
    aStart: number,
    aEnd: number,
    bStart: number,
    bEnd: number,
    tolerance = 0,
): boolean {
    if (tolerance === 0 && aStart < aEnd && bStart < bEnd) {
        return aStart < bEnd && bStart < aEnd;
    }
    return aEnd + tolerance >= bStart && aStart <= bEnd + tolerance;
}

function resolveStamp(
    stamp: EditStamp,
    resolveRelPos: (relPos: Uint8Array) => number | null,
): ResolvedStamp | null {
    const rawStart = resolveRelPos(stamp.startRel);
    const rawEnd = resolveRelPos(stamp.endRel);
    if (rawStart === null && rawEnd === null) {
        return null;
    }
    const a = rawStart ?? rawEnd!;
    const b = rawEnd ?? rawStart!;
    return {
        end: Math.max(a, b),
        isDelete: stamp.isDelete,
        peerId: stamp.peerId,
        seq: stamp.seq,
        start: Math.min(a, b),
    };
}

/**
 * Finds the winning peer (highest `seq`) among `stamps` overlapping `span`.
 * Uses exact range overlap first; falls back to small edge tolerance for
 * zero-width spans (e.g. removed module chips) or deletion stamps right at
 * the boundary of a modified value/paren.
 */
function ownerForSpan(
    stamps: readonly ResolvedStamp[],
    span: SourceSpan,
    slotSpan: SourceSpan,
    preferDelete = false,
): ResolvedStamp | null {
    // For `removed` facets, prefer an explicit deletion stamp overlapping the
    // removal point over an adjacent non-delete insertion right at its boundary
    // (e.g. Peer A deletes `.delay(0.5)` at EOF, then Peer B appends `.reverb(3)`).
    if (preferDelete) {
        const delStamps = stamps.filter((s) => s.isDelete);
        if (delStamps.length > 0) {
            const delWinner = ownerForSpan(delStamps, span, slotSpan, false);
            if (delWinner) {
                return delWinner;
            }
        }
    }

    let bestExact: ResolvedStamp | null = null;
    for (const s of stamps) {
        if (spansOverlap(s.start, s.end, span.start, span.end, 0)) {
            if (!bestExact || s.seq > bestExact.seq) {
                bestExact = s;
            }
        }
    }
    if (bestExact) {
        return bestExact;
    }

    const isZeroWidth = span.start === span.end;
    let bestNear: ResolvedStamp | null = null;
    for (const s of stamps) {
        if (!isZeroWidth && !s.isDelete) {
            continue;
        }
        if (
            spansOverlap(
                s.start,
                s.end,
                slotSpan.start,
                slotSpan.end,
                ZERO_WIDTH_TOLERANCE,
            ) &&
            spansOverlap(
                s.start,
                s.end,
                span.start,
                span.end,
                ZERO_WIDTH_TOLERANCE,
            )
        ) {
            if (!bestNear || s.seq > bestNear.seq) {
                bestNear = s;
            }
        }
    }
    return bestNear;
}

/**
 * Host-authoritative semantic-facet ownership tracker backed by Yjs
 * `RelativePosition` edit stamps.
 *
 * Every non-formatting Yjs delta appends a monotonic `{ seq, peerId, startRel, endRel }`
 * stamp anchored directly to the CRDT items. On each mutation (and on commit):
 * - We parse ONLY `afterText` once and run `diffSlotFacets(committed, live)` once per
 *   changed slot.
 * - Each dirty facet is attributed to the highest-`seq` stamp overlapping its span,
 *   natively surviving temporary syntax errors, concurrent multi-peer edits, and
 *   statement/offset shifts with zero before/after replay machinery.
 * - Any `auto` claim whose facet matches committed audio (revert or Undo) is
 *   immediately pruned, and stamps on clean regions are garbage-collected.
 */
export class HostFacetTracker {
    private readonly buffers = new Map<string, BufferStampState>();

    constructor(
        private readonly getSchemas?: () => readonly ModuleSchema[] | undefined,
    ) {}

    private paramResolver(): FacetParamResolver | undefined {
        const schemas = this.getSchemas?.();
        return schemas && schemas.length > 0
            ? createFacetParamResolver(schemas)
            : undefined;
    }

    private getOrCreateBuffer(normalizedPath: string): BufferStampState {
        let state = this.buffers.get(normalizedPath);
        if (!state) {
            state = {
                deletedBySlot: new Map(),
                nextSeq: 0,
                stamps: [],
            };
            this.buffers.set(normalizedPath, state);
        }
        return state;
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

        const beforeTree = parseTree(mutation.beforeText);
        const afterTree = parseTree(mutation.afterText);

        // Identify slots in `afterTree` that semantically changed in this
        // mutation (broken, brand-new, recovered from syntax error, or
        // canonically different from `beforeTree`). Formatting/whitespace/comment
        // edits outside strings and mini-notation patterns leave canonical AST
        // unchanged and therefore emit zero stamps.
        const changedSlots: PatchSlotNode[] = [];
        const unchangedValidSlots: PatchSlotNode[] = [];
        const changedSlotIds = new Set<string>();
        const brokenSpans: SourceSpan[] = [];

        for (const afterSlot of afterTree.slots) {
            if (isSlotBroken(afterSlot)) {
                brokenSpans.push(afterSlot.span);
                changedSlots.push(afterSlot);
                continue;
            }
            if (!isSlotValid(afterSlot)) {
                continue;
            }
            const beforeSlot = beforeTree.byId.get(afterSlot.id);
            const semanticallyChanged =
                !isSlotValid(beforeSlot) ||
                (beforeSlot.sourceText !== afterSlot.sourceText &&
                    diffSlotFacets(
                        beforeSlot.sourceText,
                        afterSlot.sourceText,
                        afterSlot.id,
                        0,
                        this.paramResolver(),
                    ).facets.length > 0);
            if (semanticallyChanged) {
                changedSlots.push(afterSlot);
                changedSlotIds.add(afterSlot.id);
            } else {
                unchangedValidSlots.push(afterSlot);
            }
        }
        const hasAnyBrokenSlot = brokenSpans.length > 0;

        // Record Yjs edit stamps ONLY for ranges touching canonically changed
        // or broken slots (clipping multi-slot bulk replacements to changed
        // slots so formatting other slots never steals their facets).
        const currentEditSpans: Array<{
            start: number;
            end: number;
            isDelete: boolean;
        }> = [];
        if (mutation.editedRanges.length > 0) {
            for (const range of mutation.editedRanges) {
                const tol = range.isDelete ? ZERO_WIDTH_TOLERANCE : 0;
                const overlappingChanged = changedSlots.filter((s) =>
                    spansOverlap(
                        range.startOffset,
                        range.endOffset,
                        s.span.start,
                        s.span.end,
                        tol,
                    ),
                );
                if (overlappingChanged.length === 0) {
                    continue;
                }
                const overlapsUnchanged = unchangedValidSlots.some((s) =>
                    spansOverlap(
                        range.startOffset,
                        range.endOffset,
                        s.span.start,
                        s.span.end,
                        0,
                    ),
                );
                if (!overlapsUnchanged) {
                    currentEditSpans.push({
                        end: range.endOffset,
                        isDelete: range.isDelete,
                        start: range.startOffset,
                    });
                    if (authorPeerId) {
                        state.stamps.push({
                            endRel: range.endRel,
                            isDelete: range.isDelete,
                            peerId: authorPeerId,
                            seq: ++state.nextSeq,
                            startRel: range.startRel,
                        });
                    }
                } else {
                    for (const s of overlappingChanged) {
                        const cStart = Math.max(
                            range.startOffset,
                            s.span.start,
                        );
                        const cEnd = Math.min(range.endOffset, s.span.end);
                        const isDel = range.isDelete || cEnd <= cStart;
                        currentEditSpans.push({
                            end: Math.max(cStart, cEnd),
                            isDelete: isDel,
                            start: cStart,
                        });
                        if (authorPeerId) {
                            const startRel = mutation.createRelPos(
                                cStart,
                                isDel ? (cStart > 0 ? -1 : 0) : 0,
                            );
                            const endRel = isDel
                                ? startRel
                                : mutation.createRelPos(cEnd, -1);
                            state.stamps.push({
                                endRel,
                                isDelete: isDel,
                                peerId: authorPeerId,
                                seq: ++state.nextSeq,
                                startRel,
                            });
                        }
                    }
                }
            }
        }

        const resolvedStamps: ResolvedStamp[] = [];
        const liveStampEntries: EditStamp[] = [];
        for (const stamp of state.stamps) {
            const resolved = resolveStamp(stamp, mutation.resolveRelPos);
            if (!resolved) {
                continue;
            }
            // If a disk sync (authorPeerId === null) semantically changed a
            // slot, drop prior peer stamps inside that slot so stale peer
            // claims do not stick to externally modified code.
            if (
                !authorPeerId &&
                changedSlots.some((s) =>
                    spansOverlap(
                        resolved.start,
                        resolved.end,
                        s.span.start,
                        s.span.end,
                        resolved.isDelete ? ZERO_WIDTH_TOLERANCE : 0,
                    ),
                )
            ) {
                continue;
            }
            resolvedStamps.push(resolved);
            liveStampEntries.push(stamp);
        }
        state.stamps = liveStampEntries;

        let claimsChanged = false;
        const retainedSpans: SourceSpan[] = [...brokenSpans];

        for (const afterSlot of afterTree.slots) {
            if (!isSlotValid(afterSlot)) {
                continue;
            }
            const slotId = afterSlot.id;
            const slotChanged = changedSlotIds.has(slotId);
            state.deletedBySlot.delete(slotId);
            const committedText = committedSources.get(slotId);

            // Brand-new uncommitted slot added while playing
            if (committedText === undefined) {
                retainedSpans.push(afterSlot.span);
                if (!slotChanged) {
                    continue;
                }
                const winner = ownerForSpan(
                    resolvedStamps,
                    afterSlot.span,
                    afterSlot.span,
                );
                const touchedSlot = currentEditSpans.some((r) =>
                    spansOverlap(
                        r.start,
                        r.end,
                        afterSlot.span.start,
                        afterSlot.span.end,
                        r.isDelete ? ZERO_WIDTH_TOLERANCE : 0,
                    ),
                );
                const ownerPeerId =
                    winner?.peerId ?? (touchedSlot ? authorPeerId : null);
                if (ownerPeerId) {
                    const res = claims.claim(
                        normalizedPath,
                        slotId,
                        ownerPeerId,
                        'auto',
                        true,
                    );
                    if (res.changed) {
                        claimsChanged = true;
                    }
                }
                continue;
            }

            // Existing committed slot: identical text is immediately clean
            if (committedText === afterSlot.sourceText) {
                if (slotChanged) {
                    const pruned = claims.pruneCleanAutoClaims(
                        normalizedPath,
                        (claimId) => belongsToSlot(claimId, slotId),
                    );
                    if (pruned) {
                        claimsChanged = true;
                    }
                }
                continue;
            }

            const committedDiff = diffSlotFacets(
                committedText,
                afterSlot.sourceText,
                slotId,
                afterSlot.span.start,
                this.paramResolver(),
            );

            if (committedDiff.facets.length === 0) {
                if (slotChanged) {
                    const pruned = claims.pruneCleanAutoClaims(
                        normalizedPath,
                        (claimId) => belongsToSlot(claimId, slotId),
                    );
                    if (pruned) {
                        claimsChanged = true;
                    }
                }
                continue;
            }

            for (const dirtyFacet of committedDiff.facets) {
                retainedSpans.push(dirtyFacet.span);
            }

            // Never mutate claims for slots untouched by this mutation (prevents
            // resurrecting released claims or stealing disconnected peers' work).
            if (!slotChanged) {
                continue;
            }

            // Determine winning owner for every dirty facet in this changed slot.
            const existingBufClaims = claims.getSnapshot()[normalizedPath];
            const existingOwnerFor = (facetId: string): string | null => {
                if (!existingBufClaims) {
                    return null;
                }
                const exact = existingBufClaims[facetId];
                if (exact) {
                    return exact.peerId;
                }
                for (const rec of Object.values(existingBufClaims)) {
                    if (facetCovers(rec.slotId, facetId)) {
                        return rec.peerId;
                    }
                }
                return null;
            };

            const desiredFacets: Array<{
                facet: DirtySlotFacet;
                ownerPeerId: string;
            }> = [];
            for (const dirtyFacet of committedDiff.facets) {
                const stampWinner = ownerForSpan(
                    resolvedStamps,
                    dirtyFacet.span,
                    afterSlot.span,
                    dirtyFacet.kind === 'removed',
                );
                const touchedFacet = currentEditSpans.some((r) =>
                    spansOverlap(
                        r.start,
                        r.end,
                        dirtyFacet.span.start,
                        dirtyFacet.span.end,
                        r.isDelete ||
                            dirtyFacet.span.start === dirtyFacet.span.end
                            ? ZERO_WIDTH_TOLERANCE
                            : 0,
                    ),
                );
                const ownerPeerId =
                    stampWinner?.peerId ??
                    existingOwnerFor(dirtyFacet.facetId) ??
                    (touchedFacet ? authorPeerId : null);
                if (ownerPeerId) {
                    desiredFacets.push({ facet: dirtyFacet, ownerPeerId });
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
            for (const { facet, ownerPeerId } of splitFirst) {
                const res = claims.claim(
                    normalizedPath,
                    facet.facetId,
                    ownerPeerId,
                    'auto',
                    true,
                );
                if (res.changed) {
                    claimsChanged = true;
                }
            }

            // Immediately release any `auto` claim on this slot that reverted
            // back to matching committed audio (or stale `::delete` after Undo).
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
        }

        // Handle cleanly deleted committed slots and deleted brand-new slots
        // when no syntax-broken region is currently obscuring slot boundaries.
        if (!hasAnyBrokenSlot) {
            const liveSlotIds = new Set(
                afterTree.slots
                    .filter((s) => isClaimableSlot(s))
                    .map((s) => s.id),
            );
            const beforeSlotIds = new Set(
                beforeTree.slots
                    .filter((s) => isClaimableSlot(s))
                    .map((s) => s.id),
            );
            for (const committedSlotId of committedSources.keys()) {
                if (liveSlotIds.has(committedSlotId)) {
                    continue;
                }
                const deleteClaimId = makeFacetId(committedSlotId, 'delete');
                const deletedInThisMutation =
                    beforeSlotIds.has(committedSlotId);
                const ownerPeerId =
                    (deletedInThisMutation ? authorPeerId : null) ??
                    state.deletedBySlot.get(committedSlotId) ??
                    null;
                if (ownerPeerId && deletedInThisMutation) {
                    state.deletedBySlot.set(committedSlotId, ownerPeerId);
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
                        ownerPeerId,
                        'auto',
                        true,
                    );
                    if (res.changed) {
                        claimsChanged = true;
                    }
                }
            }
            // Prune `auto` claims for brand-new uncommitted slots that were deleted.
            const prunedDeleted = claims.pruneCleanAutoClaims(
                normalizedPath,
                (claimId) => {
                    const { slotId } = parseFacetId(claimId);
                    return (
                        !liveSlotIds.has(slotId) &&
                        !committedSources.has(slotId)
                    );
                },
            );
            if (prunedDeleted) {
                claimsChanged = true;
            }
        }

        // Garbage-collect stamps on clean regions first, then enforce the buffer cap.
        this.pruneStamps(state, resolvedStamps, retainedSpans);
        if (state.stamps.length > MAX_STAMPS_PER_BUFFER) {
            state.stamps.splice(0, state.stamps.length - MAX_STAMPS_PER_BUFFER);
        }

        return claimsChanged;
    }

    /**
     * Clear stamps overlapping an explicitly claimed or manually released
     * slot/facet so subsequent edits never undo explicit takeovers or
     * resurrect released claims.
     */
    onClaimOverridden(
        normalizedPath: string,
        claimId: string,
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
        state.stamps = state.stamps.filter((stamp) => {
            const r = resolveStamp(stamp, resolveRelPos);
            if (!r) {
                return false;
            }
            return !clearSpans.some((span) =>
                spansOverlap(
                    r.start,
                    r.end,
                    span.start,
                    span.end,
                    r.isDelete || span.start === span.end
                        ? ZERO_WIDTH_TOLERANCE
                        : 0,
                ),
            );
        });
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
                retainedSpans.push(slot.span);
                continue;
            }
            if (committedText === slot.sourceText) {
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
            this.pruneStamps(state, resolvedStamps, retainedSpans);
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

    private pruneStamps(
        state: BufferStampState,
        resolved: readonly ResolvedStamp[],
        retainedSpans: readonly SourceSpan[],
    ): void {
        if (retainedSpans.length === 0) {
            state.stamps.length = 0;
            return;
        }
        const kept: EditStamp[] = [];
        for (let i = 0; i < state.stamps.length; i++) {
            const r = resolved[i];
            if (!r) {
                continue;
            }
            const needed = retainedSpans.some((span) =>
                spansOverlap(
                    r.start,
                    r.end,
                    span.start,
                    span.end,
                    ZERO_WIDTH_TOLERANCE,
                ),
            );
            if (needed) {
                kept.push(state.stamps[i]);
            }
        }
        state.stamps = kept;
    }

    onPeerDisconnected(peerId: string): void {
        for (const state of this.buffers.values()) {
            if (state.stamps.length > 0) {
                state.stamps = state.stamps.filter((s) => s.peerId !== peerId);
            }
            for (const [slotId, owner] of [...state.deletedBySlot]) {
                if (owner === peerId) {
                    state.deletedBySlot.delete(slotId);
                }
            }
        }
    }

    clearAll(): void {
        this.buffers.clear();
    }

    clearExcept(keepPath: string): void {
        for (const path of [...this.buffers.keys()]) {
            if (path !== keepPath) {
                this.buffers.delete(path);
            }
        }
    }

    deletePath(normalized: string): void {
        for (const path of [...this.buffers.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.buffers.delete(path);
            }
        }
    }

    remapPath(oldNorm: string, newNorm: string): void {
        const next = new Map<string, BufferStampState>();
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
