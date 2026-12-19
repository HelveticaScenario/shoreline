import {
    buildPatchDocumentTree,
    isTrackSlotKind,
    parseShoreline,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';

export const MAX_STAMPS_PER_BUFFER = 1024;
export const ZERO_WIDTH_TOLERANCE = 2;

export interface EditStamp {
    seq: number;
    /** `null` once its author disconnected or its claim was overridden. */
    peerId: string | null;
    startRel: Uint8Array;
    endRel: Uint8Array;
    isDelete: boolean;
}

export interface ResolvedStamp {
    seq: number;
    peerId: string | null;
    start: number;
    end: number;
    isDelete: boolean;
}

export interface BufferStampState {
    nextSeq: number;
    stamps: EditStamp[];
    /** Last peer who cleanly deleted a committed slot (cleared if restored or committed). */
    deletedBySlot: Map<string, string>;
    /** The last mutation's text and its tree, the next mutation's before tree. */
    lastTree: { text: string; tree: PatchDocumentTree } | null;
}

export function isClaimableSlot(slot: PatchSlotNode): boolean {
    return (
        isTrackSlotKind(slot.kind) ||
        slot.kind === 'const' ||
        slot.kind === 'statement' ||
        slot.kind === 'globalSetting' ||
        slot.kind === 'globalCall'
    );
}

export function isSlotValid(
    slot: PatchSlotNode | undefined,
): slot is PatchSlotNode {
    return Boolean(
        slot &&
        isClaimableSlot(slot) &&
        !slot.broken &&
        slot.validity !== 'syntax_error',
    );
}

export function isSlotBroken(slot: PatchSlotNode): boolean {
    return (
        slot.kind === 'broken' ||
        Boolean(slot.broken) ||
        slot.validity === 'syntax_error'
    );
}

export function parseTree(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}

export function spansOverlap(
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

export function resolveStamp(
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
export function ownerForSpan(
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
 * Keeps only the stamps of `state` whose resolved range (same index in
 * `resolved`) overlaps a retained span.
 */
export function pruneStamps(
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
