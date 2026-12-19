import {
    isTrackSlotKind,
    LineIndex,
    type PatchDocumentTree,
    type PatchSlotKind,
} from '@shoreline/lang';

export interface TrackSlotSummary {
    id: string;
    name: string;
    kind: PatchSlotKind;
}

export interface SlotFoldingRange {
    /** 1-based start line (what Monaco's `FoldingRangeProvider` expects). */
    start: number;
    /** 1-based end line (inclusive). */
    end: number;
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
