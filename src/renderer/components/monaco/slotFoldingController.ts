import {
    belongsToSlot,
    isTrackSlotKind,
    LineIndex,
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
        kind === 'statement' ||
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

    const claimRecords = Object.values(claims);
    for (const slot of tree.slots) {
        const direct = claims[slot.id];
        let ownerPeerId: string | null = direct?.peerId ?? null;
        if (!ownerPeerId) {
            const subOwners = new Set<string>();
            for (const rec of claimRecords) {
                if (belongsToSlot(rec.slotId, slot.id)) {
                    subOwners.add(rec.peerId);
                }
            }
            if (subOwners.size === 1) {
                ownerPeerId = [...subOwners][0];
            } else if (selfPeerId && subOwners.has(selfPeerId)) {
                ownerPeerId = selfPeerId;
            } else if (subOwners.size > 1) {
                ownerPeerId = [...subOwners][0];
            }
        }
        if (!ownerPeerId) {
            continue;
        }
        const owner = peerById.get(ownerPeerId);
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
            isSelf: ownerPeerId === selfPeerId,
            lineNumber: startPos.line + 1,
            ownerName: owner.name,
            slotId: slot.id,
        });
    }
    return badges;
}
