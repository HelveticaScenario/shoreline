import type { QueuedTrigger } from '@modular/core';
import { belongsToSlot, parseFacetId } from '@shoreline/lang';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import type { SlotMergePlan } from '../dsl/slotRegistry';
import type { PreparedRun } from './hostRunScope';

/** The `run` command for a committed merge, naming the slots it changes. */
export function buildRunCommand(fields: {
    atBar: number | undefined;
    bufferPath: string;
    clock: SessionClockState;
    plan: SlotMergePlan;
    senderId: string;
    seq: number;
    source: string;
    trigger: QueuedTrigger;
}): SessionPlaybackCommand {
    const { diff } = fields.plan;
    const updatedSlots = [...diff.addedSlots, ...diff.updatedSlots];
    return {
        atBar: fields.atBar,
        bufferPath: fields.bufferPath,
        clock: { ...fields.clock },
        kind: 'run',
        senderId: fields.senderId,
        seq: fields.seq,
        source: fields.source,
        trigger: fields.trigger,
        ...(updatedSlots.length > 0 ? { updatedSlots } : {}),
    };
}

/**
 * The claim ids a committed run settles, so the sender's claims on them
 * auto-release: whole slots in the run's target set, the facets applied in
 * partially spliced slots, and claims whose facets already matched.
 */
export function committedClaimIds(
    plan: SlotMergePlan,
    prepared: PreparedRun,
    targetSlotIds: readonly string[] | undefined,
): string[] {
    const { diff } = plan;
    const { effectiveTargetSet, noopClaimIds, partialAppliedBySlot } = prepared;
    const committedClaims: string[] = [...noopClaimIds];
    for (const slotId of [
        ...diff.addedSlots,
        ...diff.updatedSlots,
        ...diff.unchangedSlots,
        ...diff.removedSlots,
    ]) {
        if (effectiveTargetSet && !effectiveTargetSet.has(slotId)) {
            continue;
        }
        const partialFacets = partialAppliedBySlot.get(slotId);
        if (partialFacets) {
            committedClaims.push(...partialFacets);
        } else {
            committedClaims.push(slotId);
        }
    }
    // Also ensure any whole-slot target that was already committed & unchanged
    // or had sub-facets fully applied is included for auto-release.
    if (targetSlotIds) {
        const committedSlotSet = new Set([
            ...diff.addedSlots,
            ...diff.updatedSlots,
            ...diff.unchangedSlots,
        ]);
        for (const cid of targetSlotIds) {
            const { slotId } = parseFacetId(cid);
            if (
                committedSlotSet.has(slotId) &&
                !partialAppliedBySlot.has(slotId) &&
                belongsToSlot(cid, slotId)
            ) {
                committedClaims.push(cid);
            }
        }
    }
    return [...new Set(committedClaims)];
}
