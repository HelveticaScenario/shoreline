import {
    facetCovers,
    type DirtyFacetKind,
    type LineIndex,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
    SlotClaimRecord,
} from '../../../shared/sessionTypes';
import type { LiveDirtyFacetVisual } from './liveSlotStatus';

function findOwnerClaim(
    claims: BufferSlotClaims | undefined,
    facetId: string,
): SlotClaimRecord | null {
    if (!claims) {
        return null;
    }
    const direct = claims[facetId];
    if (direct) {
        return direct;
    }
    let best: SlotClaimRecord | null = null;
    for (const rec of Object.values(claims)) {
        if (facetCovers(rec.slotId, facetId)) {
            // Prefer the most specific covering claim.
            if (!best || rec.slotId.length > best.slotId.length) {
                best = rec;
            }
        }
    }
    return best;
}

export interface DirtyFacetContext {
    source: string;
    lines: LineIndex;
    claims: BufferSlotClaims | undefined;
    peerById: ReadonlyMap<string, SessionPeer>;
    selfId: string | null | undefined;
}

/**
 * Returns a function that appends the visual for one dirty code span to
 * `dirtyFacets`, with the peer that claimed it and its hover message.
 */
export function createDirtyFacetPusher(
    dirtyFacets: LiveDirtyFacetVisual[],
    { claims, lines, peerById, selfId, source }: DirtyFacetContext,
): (
    slotId: string,
    facetId: string,
    kind: DirtyFacetKind,
    label: string,
    startOffset: number,
    endOffset: number,
    isNewSlot?: boolean,
) => void {
    return (
        slotId: string,
        facetId: string,
        kind: DirtyFacetKind,
        label: string,
        startOffset: number,
        endOffset: number,
        isNewSlot = false,
    ) => {
        const clampedStart = Math.max(0, Math.min(startOffset, source.length));
        const clampedEnd =
            kind === 'removed' && startOffset === endOffset
                ? clampedStart
                : Math.max(
                      clampedStart,
                      Math.min(
                          endOffset > clampedStart
                              ? endOffset
                              : clampedStart + 1,
                          source.length,
                      ),
                  );
        const startPos = lines.positionAt(clampedStart);
        const endPos = lines.positionAt(clampedEnd);
        const claim = findOwnerClaim(claims, facetId);
        const peer = claim ? peerById.get(claim.peerId) : undefined;
        const isSelf = Boolean(claim && selfId && claim.peerId === selfId);
        const ownerName = claim
            ? isSelf
                ? 'you'
                : (peer?.name ?? 'Peer')
            : null;
        const message = isNewSlot
            ? ownerName
                ? `New slot · ${ownerName}`
                : 'New slot (unapplied)'
            : kind === 'removed'
              ? ownerName
                  ? `Removed ${label} · ${ownerName}`
                  : `Removed ${label}`
              : ownerName
                ? `Unapplied ${label} edit · ${ownerName}`
                : `Unapplied ${label} edit`;
        dirtyFacets.push({
            endColumn: endPos.character + 1,
            endLine: endPos.line + 1,
            facetId,
            isSelf,
            kind,
            label,
            message,
            ownerName,
            ownerPeerId: claim?.peerId ?? null,
            slotId,
            startColumn: startPos.character + 1,
            startLine: startPos.line + 1,
        });
    };
}
