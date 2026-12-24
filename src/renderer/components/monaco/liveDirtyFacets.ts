import {
    facetCovers,
    type DirtySlotFacet,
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

type DirtyFacet = Omit<DirtySlotFacet, 'facetKey'>;

/**
 * Returns a function that appends the visual for one dirty code span to
 * `dirtyFacets`, with the peer that claimed it and its hover message.
 */
export function createDirtyFacetPusher(
    dirtyFacets: LiveDirtyFacetVisual[],
    { claims, lines, peerById, selfId, source }: DirtyFacetContext,
): (
    facet: DirtyFacet,
    slot?: { isNewSlot?: boolean; afterLine?: number | null },
) => void {
    return (
        { committedText, facetId, joint, kind, label, slotId, span },
        { afterLine = null, isNewSlot = false } = {},
    ) => {
        const { end: endOffset, start: startOffset } = span;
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
        const isOrphaned = Boolean(claim && !isSelf && !peer);
        const ownerName = isSelf ? 'you' : (peer?.name ?? null);
        const what = isNewSlot
            ? 'New slot'
            : kind === 'removed'
              ? `Removed ${label}`
              : `Unapplied ${label} edit`;
        const message = isOrphaned
            ? `${what} · its performer left the session`
            : ownerName
              ? `${what} · ${ownerName}`
              : isNewSlot
                ? `${what} (unapplied)`
                : what;
        dirtyFacets.push({
            ...(afterLine !== null && { afterLine }),
            endColumn: endPos.character + 1,
            endLine: endPos.line + 1,
            facetId,
            isOrphaned,
            isSelf,
            ...(joint && { joint }),
            kind,
            label,
            message,
            ownerName,
            ownerPeerId: claim?.peerId ?? null,
            playing: committedText,
            slotId,
            startColumn: startPos.character + 1,
            startLine: startPos.line + 1,
        });
    };
}
