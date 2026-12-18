import {
    belongsToSlot,
    diffSlotFacets,
    facetCovers,
    findFacetAtOffset,
    isTrackSlotKind,
    LineIndex,
    parseFacetId,
    type PatchDocumentTree,
    type PatchSlotKind,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../shared/sessionTypes';

export interface TrackSlotSummary {
    id: string;
    name: string;
    kind: PatchSlotKind;
}

export interface ScopedFoldTarget {
    slotId: string;
    /** 0-based start line (what Monaco's `editor.fold` / `editor.unfold` `selectionLines` expects). */
    startLine: number;
    /** 0-based end line (inclusive). */
    endLine: number;
}

export interface SlotFoldingRange {
    /** 1-based start line (what Monaco's `FoldingRangeProvider` expects). */
    start: number;
    /** 1-based end line (inclusive). */
    end: number;
}

export interface SlotOwnerBadge {
    slotId: string;
    /** 1-based line number of the slot's header line. */
    lineNumber: number;
    /** 1-based column at end of the header line. */
    endColumn: number;
    ownerName: string;
    isSelf: boolean;
}

function isClaimableKind(kind: PatchSlotKind): boolean {
    return (
        isTrackSlotKind(kind) ||
        kind === 'const' ||
        kind === 'globalSetting' ||
        kind === 'globalCall'
    );
}

/**
 * Lists all top-level track/group/bus slots in source order.
 */
export function listTrackSlots(tree: PatchDocumentTree): TrackSlotSummary[] {
    const out: TrackSlotSummary[] = [];
    for (const slot of tree.slots) {
        if (!isTrackSlotKind(slot.kind) || !slot.name) {
            continue;
        }
        out.push({ id: slot.id, kind: slot.kind, name: slot.name });
    }
    return out;
}

/**
 * Lists all top-level claimable slots (tracks, groups, buses, const bindings,
 * and global settings/calls) in source order.
 */
export function listClaimableSlots(
    tree: PatchDocumentTree,
): TrackSlotSummary[] {
    const out: TrackSlotSummary[] = [];
    for (const slot of tree.slots) {
        if (!isClaimableKind(slot.kind)) {
            continue;
        }
        const label = slot.name ?? slot.id.replace(/^[a-z]+:/, '');
        if (!label) {
            continue;
        }
        out.push({ id: slot.id, kind: slot.kind, name: label });
    }
    return out;
}

/**
 * Returns the top-level track/group/bus slot covering UTF-16 `offset`, or
 * `null` if the cursor is outside any track slot.
 */
export function findTrackSlotAtOffset(
    tree: PatchDocumentTree,
    offset: number,
): TrackSlotSummary | null {
    for (const slot of tree.slots) {
        if (!isTrackSlotKind(slot.kind) || !slot.name) {
            continue;
        }
        if (offset >= slot.span.start && offset <= slot.span.end) {
            return { id: slot.id, kind: slot.kind, name: slot.name };
        }
    }
    return null;
}

/**
 * Returns any top-level claimable slot (track, group, bus, const, setting, or
 * global call) covering UTF-16 `offset`, or `null` if outside any claimable slot.
 */
export function findClaimableSlotAtOffset(
    tree: PatchDocumentTree,
    offset: number,
): TrackSlotSummary | null {
    for (const slot of tree.slots) {
        if (!isClaimableKind(slot.kind)) {
            continue;
        }
        if (offset >= slot.span.start && offset <= slot.span.end) {
            const label = slot.name ?? slot.id.replace(/^[a-z]+:/, '');
            return { id: slot.id, kind: slot.kind, name: label };
        }
    }
    return null;
}

/**
 * Returns 1-based folding ranges for every multiline top-level slot so Monaco
 * can fold any track/const to its 1-line header synchronously without waiting
 * on async LSP folding ranges or skipping 2-line closing-bracket tracks.
 */
export function computeSlotFoldingRanges(
    tree: PatchDocumentTree,
): SlotFoldingRange[] {
    const lines = new LineIndex(tree.source);
    const ranges: SlotFoldingRange[] = [];
    for (const slot of tree.slots) {
        if (!isClaimableKind(slot.kind)) {
            continue;
        }
        const startLine = lines.positionAt(slot.span.start).line;
        const endLine = lines.positionAt(slot.span.end).line;
        if (endLine > startLine) {
            ranges.push({ end: endLine + 1, start: startLine + 1 });
        }
    }
    return ranges;
}

/**
 * Returns 0-based fold targets for multiline track/group/bus slots that should
 * be folded to their 1-line header when Scoped View (`focusOwnedOnly`) is
 * enabled in a multiplayer session.
 *
 * Keeps `const`, global settings, and slots owned by `selfPeerId` expanded.
 */
export function computeScopedFoldTargets(
    tree: PatchDocumentTree,
    claims: BufferSlotClaims | undefined,
    selfPeerId: string | null,
    focusOwnedOnly: boolean,
): ScopedFoldTarget[] {
    if (!focusOwnedOnly || !selfPeerId) {
        return [];
    }
    const lines = new LineIndex(tree.source);
    const targets: ScopedFoldTarget[] = [];
    for (const slot of tree.slots) {
        if (!isTrackSlotKind(slot.kind)) {
            continue;
        }
        const ownsSlotOrFacet =
            claims !== undefined &&
            Object.values(claims).some(
                (rec) =>
                    rec.peerId === selfPeerId &&
                    belongsToSlot(rec.slotId, slot.id),
            );
        if (ownsSlotOrFacet) {
            continue;
        }
        const startLine = lines.positionAt(slot.span.start).line;
        const endLine = lines.positionAt(slot.span.end).line;
        if (endLine > startLine) {
            targets.push({ endLine, slotId: slot.id, startLine });
        }
    }
    return targets;
}

/**
 * Returns 0-based start line numbers of multiline track/group/bus slots that
 * should be folded to their 1-line header when Scoped View (`focusOwnedOnly`)
 * is enabled in a multiplayer session.
 */
export function computeScopedFoldLines(
    tree: PatchDocumentTree,
    claims: BufferSlotClaims | undefined,
    selfPeerId: string | null,
    focusOwnedOnly: boolean,
): number[] {
    return computeScopedFoldTargets(
        tree,
        claims,
        selfPeerId,
        focusOwnedOnly,
    ).map((t) => t.startLine);
}

export interface EditClaimActions {
    /** Granular facet IDs (or whole-slot IDs for new slots) to claim with `takeover: true` (last editor is owner). */
    toClaim: string[];
    /** Existing `auto` claim IDs held by `selfPeerId` that reverted back to matching committed audio. */
    toRelease: string[];
}

/**
 * Computes granular auto-claim and revert-auto-release actions for a local edit
 * in a multiplayer buffer:
 * - While running, editing a dirty semantic facet claims that exact facet for
 *   `selfPeerId` (last editor wins).
 * - If a facet owned via `auto` reverts back to matching committed audio (by
 *   typing back or Undo), it is immediately released.
 * - While stopped (no committed baseline yet), no auto-claims are created so
 *   initial Play always starts the full patch cleanly.
 */
export function computeEditClaimActions(
    tree: PatchDocumentTree,
    editOffsets: readonly number[],
    claims: BufferSlotClaims | undefined,
    selfPeerId: string | null,
    options: {
        isRunningBuffer: boolean;
        committedSources: ReadonlyMap<string, string>;
    },
): EditClaimActions {
    if (
        !selfPeerId ||
        !options.isRunningBuffer ||
        options.committedSources.size === 0
    ) {
        return { toClaim: [], toRelease: [] };
    }
    const { committedSources } = options;
    const toClaimSet = new Set<string>();
    const toReleaseSet = new Set<string>();
    const diffCache = new Map<string, ReturnType<typeof diffSlotFacets>>();

    const getDiff = (slotId: string) => {
        if (diffCache.has(slotId)) {
            return diffCache.get(slotId)!;
        }
        const slot = tree.byId.get(slotId);
        const committed = committedSources.get(slotId);
        if (
            !slot ||
            slot.broken ||
            slot.validity === 'syntax_error' ||
            committed === undefined
        ) {
            return null;
        }
        const diff = diffSlotFacets(
            committed,
            slot.sourceText,
            slotId,
            slot.span.start,
        );
        diffCache.set(slotId, diff);
        return diff;
    };

    // 1. Release any `auto` claim owned by `selfPeerId` whose facets are now clean.
    if (claims) {
        for (const rec of Object.values(claims)) {
            if (rec.peerId !== selfPeerId || rec.mode !== 'auto') {
                continue;
            }
            const { slotId } = parseFacetId(rec.slotId);
            const diff = getDiff(slotId);
            if (!diff) {
                continue;
            }
            const stillDirty = diff.facets.some((f) =>
                facetCovers(rec.slotId, f.facetId),
            );
            if (!stillDirty) {
                toReleaseSet.add(rec.slotId);
            }
        }
    }

    // 2. Auto-claim the narrowest dirty facet covering each edited offset (last editor is owner).
    const hasExplicitParent = (targetFacetId: string): boolean => {
        if (!claims) {
            return false;
        }
        return Object.values(claims).some(
            (rec) =>
                rec.peerId === selfPeerId &&
                rec.mode === 'explicit' &&
                facetCovers(rec.slotId, targetFacetId),
        );
    };

    for (const offset of editOffsets) {
        const slotSummary = findClaimableSlotAtOffset(tree, offset);
        if (!slotSummary) {
            continue;
        }
        const slot = tree.byId.get(slotSummary.id);
        if (!slot || slot.broken || slot.validity === 'syntax_error') {
            continue;
        }
        const committedText = committedSources.get(slot.id);
        if (committedText === undefined) {
            // Brand-new slot added while playing: claim the whole new slot.
            if (
                claims?.[slot.id]?.peerId !== selfPeerId &&
                !hasExplicitParent(slot.id)
            ) {
                toClaimSet.add(slot.id);
            }
            continue;
        }
        const diff = getDiff(slot.id);
        if (!diff || diff.facets.length === 0) {
            continue;
        }
        // Pick the narrowest dirty facet enclosing `offset`, or nearest dirty facet
        // when a deletion anchored slightly before/after the cursor.
        let targetFacetId: string | null = null;
        let bestSpanLen = Number.POSITIVE_INFINITY;
        for (const f of diff.facets) {
            if (offset >= f.span.start && offset <= f.span.end) {
                const len = f.span.end - f.span.start;
                if (len < bestSpanLen) {
                    bestSpanLen = len;
                    targetFacetId = f.facetId;
                }
            }
        }
        if (!targetFacetId) {
            const candidate = findFacetAtOffset(slot, offset, committedText);
            const matchingDirty = diff.facets.find(
                (f) =>
                    f.facetId === candidate ||
                    facetCovers(candidate, f.facetId) ||
                    facetCovers(f.facetId, candidate),
            );
            if (matchingDirty) {
                targetFacetId = matchingDirty.facetId;
            } else {
                // Only match a nearby `removed` dirty facet (where deleting a
                // property/arg leaves the cursor adjacent to its removed anchor);
                // never steal an unrelated dirty facet when reverting a clean one.
                let nearestDist = 4;
                for (const f of diff.facets) {
                    if (f.kind !== 'removed') {
                        continue;
                    }
                    const dist =
                        offset < f.span.start
                            ? f.span.start - offset
                            : offset > f.span.end
                              ? offset - f.span.end
                              : 0;
                    if (dist <= nearestDist) {
                        nearestDist = dist;
                        targetFacetId = f.facetId;
                    }
                }
            }
        }
        if (
            targetFacetId &&
            claims?.[targetFacetId]?.peerId !== selfPeerId &&
            !hasExplicitParent(targetFacetId)
        ) {
            toClaimSet.add(targetFacetId);
            toReleaseSet.delete(targetFacetId);
        }
    }

    return {
        toClaim: [...toClaimSet],
        toRelease: [...toReleaseSet],
    };
}

/**
 * When a peer edits at `offset` inside an unclaimed top-level track/group/bus
 * slot, returns its canonical `slotId` to auto-claim; returns `null` otherwise.
 */
export function detectAutoClaimSlot(
    tree: PatchDocumentTree,
    offset: number,
    claims: BufferSlotClaims | undefined,
    selfPeerId: string | null,
): string | null {
    if (!selfPeerId) {
        return null;
    }
    const slot = findTrackSlotAtOffset(tree, offset);
    if (!slot || claims?.[slot.id]) {
        return null;
    }
    return slot.id;
}

/**
 * Computes subtle end-of-header-line owner badges for all claimed slots in
 * `tree`, so folded 1-line tracks remain clearly labeled by owner.
 */
export function computeSlotOwnerBadges(
    tree: PatchDocumentTree,
    claims: BufferSlotClaims | undefined,
    peers: readonly SessionPeer[],
    selfPeerId: string | null,
): SlotOwnerBadge[] {
    if (!claims) {
        return [];
    }
    const peerById = new Map(peers.map((p) => [p.id, p]));
    const lines = new LineIndex(tree.source);
    const badges: SlotOwnerBadge[] = [];

    for (const slot of tree.slots) {
        const claim = claims[slot.id];
        if (!claim) {
            continue;
        }
        const owner = peerById.get(claim.peerId);
        if (!owner) {
            continue;
        }
        const startPos = lines.positionAt(slot.span.start);
        const lineStart = lines.offsetAt(startPos.line, 0);
        const nextLineIdx = tree.source.indexOf('\n', lineStart);
        let lineEndOffset =
            nextLineIdx === -1 ? tree.source.length : nextLineIdx;
        if (
            lineEndOffset > lineStart &&
            tree.source.charCodeAt(lineEndOffset - 1) === 13
        ) {
            lineEndOffset -= 1;
        }
        badges.push({
            endColumn: lineEndOffset - lineStart + 1,
            isSelf: claim.peerId === selfPeerId,
            lineNumber: startPos.line + 1,
            ownerName: owner.name,
            slotId: slot.id,
        });
    }
    return badges;
}
