import {
    isTrackSlotKind,
    LineIndex,
    type PatchDocumentTree,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../shared/sessionTypes';

export interface SlotOwnerBadge {
    slotId: string;
    /** 1-based line number of the slot's header line. */
    lineNumber: number;
    /** 1-based column at end of the header line. */
    endColumn: number;
    ownerName: string;
    isSelf: boolean;
}

/**
 * Returns 1-based start line numbers of multiline track/group/bus slots that
 * should be folded to their 1-line header when Scoped View (`focusOwnedOnly`)
 * is enabled in a multiplayer session.
 *
 * Keeps `const`, global settings, and slots owned by `selfPeerId` expanded.
 */
export function computeScopedFoldLines(
    tree: PatchDocumentTree,
    claims: BufferSlotClaims | undefined,
    selfPeerId: string | null,
    focusOwnedOnly: boolean,
): number[] {
    if (!focusOwnedOnly || !selfPeerId) {
        return [];
    }
    const lines = new LineIndex(tree.source);
    const foldLines: number[] = [];
    for (const slot of tree.slots) {
        if (!isTrackSlotKind(slot.kind)) {
            continue;
        }
        const claim = claims?.[slot.id];
        if (claim && claim.peerId === selfPeerId) {
            continue;
        }
        const startLine = lines.positionAt(slot.span.start).line;
        const endLine = lines.positionAt(slot.span.end).line;
        if (endLine > startLine) {
            foldLines.push(startLine + 1);
        }
    }
    return foldLines;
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
    for (const slot of tree.slots) {
        if (!isTrackSlotKind(slot.kind)) {
            continue;
        }
        if (offset >= slot.span.start && offset <= slot.span.end) {
            if (claims?.[slot.id]) {
                return null;
            }
            return slot.id;
        }
    }
    return null;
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
