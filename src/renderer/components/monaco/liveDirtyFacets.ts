import {
    facetCovers,
    type DirtySlotFacet,
    type LineIndex,
    type SourceSpan,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
    SlotClaimRecord,
} from '../../../shared/sessionTypes';
import type { PlacedStatement } from './keptMarks';
import type { LiveDirtyFacetVisual } from './liveSlotStatus';
import { toMonacoRange } from './positions';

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

/** Where a facet is, beside its own span. */
interface FacetPlace {
    /** Its statement, or null for a statement that is not in the text. */
    statement: PlacedStatement | null;
    afterLine?: number | null;
}

/**
 * Returns a function that gives the visual of a dirty facet, with the peer
 * that claimed it and its hover message.
 */
export function dirtyFacetVisuals({
    claims,
    lines,
    peers,
    selfId,
}: {
    lines: LineIndex;
    claims: BufferSlotClaims | undefined;
    peers: readonly SessionPeer[];
    selfId: string | null | undefined;
}): (
    facet: Omit<DirtySlotFacet, 'facetKey'>,
    place: FacetPlace,
) => LiveDirtyFacetVisual {
    const peerById = new Map(peers.map((p) => [p.id, p]));
    const rangeOf = ({ end, start }: SourceSpan) =>
        toMonacoRange({
            end: lines.positionAt(end),
            start: lines.positionAt(start),
        });
    return (
        { committedText, facetId, joint, kind, label, slotId, span },
        { afterLine = null, statement },
    ) => {
        const claim = findOwnerClaim(claims, facetId);
        const peer = claim ? peerById.get(claim.peerId) : undefined;
        const isSelf = Boolean(claim && selfId && claim.peerId === selfId);
        const isOrphaned = Boolean(claim && !isSelf && !peer);
        const ownerName = isSelf ? 'you' : (peer?.name ?? null);
        const isNewSlot = kind === 'added' && facetId === slotId;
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
        return {
            ...(afterLine !== null && { afterLine }),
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
            range: rangeOf(span),
            slotId,
            statement: statement && {
                code: statement.code,
                range: rangeOf(statement.span),
            },
        };
    };
}
