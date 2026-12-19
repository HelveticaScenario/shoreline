import {
    diffSlotFacets,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import {
    isSlotBroken,
    isSlotValid,
    resolveStamp,
    spansOverlap,
    ZERO_WIDTH_TOLERANCE,
    type BufferStampState,
    type ResolvedStamp,
} from './hostFacetStamps';
import type { DocTextMutation } from './docTextMutation';

export interface EditSpan {
    start: number;
    end: number;
    isDelete: boolean;
}

export interface MutationSlots {
    changedSlots: PatchSlotNode[];
    unchangedValidSlots: PatchSlotNode[];
    changedSlotIds: Set<string>;
    brokenSpans: SourceSpan[];
}

/**
 * Identify slots in `afterTree` that semantically changed in this mutation
 * (broken, brand-new, recovered from syntax error, or canonically different
 * from `beforeTree`). Formatting/whitespace/comment edits outside strings and
 * mini-notation patterns leave canonical AST unchanged and therefore emit
 * zero stamps.
 */
export function classifyMutationSlots(
    beforeTree: PatchDocumentTree,
    afterTree: PatchDocumentTree,
    paramResolver: FacetParamResolver | undefined,
): MutationSlots {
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
                    paramResolver,
                ).facets.length > 0);
        if (semanticallyChanged) {
            changedSlots.push(afterSlot);
            changedSlotIds.add(afterSlot.id);
        } else {
            unchangedValidSlots.push(afterSlot);
        }
    }
    return { brokenSpans, changedSlotIds, changedSlots, unchangedValidSlots };
}

/**
 * Record Yjs edit stamps ONLY for ranges touching canonically changed or
 * broken slots (clipping multi-slot bulk replacements to changed slots so
 * formatting other slots never steals their facets). Returns the edited spans
 * of this mutation.
 */
export function recordEditStamps(
    mutation: DocTextMutation,
    slots: MutationSlots,
    state: BufferStampState,
    authorPeerId: string | null,
): EditSpan[] {
    const currentEditSpans: EditSpan[] = [];
    for (const range of mutation.editedRanges) {
        const tol = range.isDelete ? ZERO_WIDTH_TOLERANCE : 0;
        const overlappingChanged = slots.changedSlots.filter((s) =>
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
        const overlapsUnchanged = slots.unchangedValidSlots.some((s) =>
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
            continue;
        }
        for (const s of overlappingChanged) {
            const cStart = Math.max(range.startOffset, s.span.start);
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
    return currentEditSpans;
}

/**
 * Resolve every stamp of `state` against the post-mutation document, dropping
 * stamps that do not resolve. Returns the resolved stamps in the same order
 * as the surviving `state.stamps`.
 */
export function resolveMutationStamps(
    state: BufferStampState,
    resolveRelPos: (relPos: Uint8Array) => number | null,
    authorPeerId: string | null,
    changedSlots: readonly PatchSlotNode[],
): ResolvedStamp[] {
    const resolvedStamps: ResolvedStamp[] = [];
    const liveStampEntries: BufferStampState['stamps'] = [];
    for (const stamp of state.stamps) {
        const resolved = resolveStamp(stamp, resolveRelPos);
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
    return resolvedStamps;
}
