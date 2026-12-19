import type { QueuedTrigger } from '@modular/core';
import { belongsToSlot, parseFacetId } from '@shoreline/lang';
import type { AuditionMark } from '../../shared/auditionTypes';
import type { SongMark } from '../../shared/song/songTypes';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import type { SlotMergePlan } from '../dsl/slotRegistry';
import type { PreparedRun } from './hostRunScope';
import { clampSlotStatuses } from './slotStatusWire';

/**
 * The `run` command for a committed merge: its slot diff and the broken
 * slots peers mark, leaving out slots held back only because they are
 * unclaimed, cut to the limits peers accept.
 */
export function buildRunCommand(fields: {
    atBar: number | undefined;
    audition?: AuditionMark;
    bufferPath: string;
    clock: SessionClockState;
    plan: SlotMergePlan;
    senderId: string;
    seq: number;
    song?: SongMark;
    source: string;
    trigger: QueuedTrigger;
}): SessionPlaybackCommand {
    const { diff, slotStatuses } = fields.plan;
    const updatedSlots = [...diff.addedSlots, ...diff.updatedSlots];
    const brokenStatuses = slotStatuses.filter(
        (s) =>
            (s.status === 'stale_running' || s.status === 'hole') &&
            s.reason !== 'unclaimed',
    );
    const brokenHoleSlots = brokenStatuses
        .filter((s) => s.status === 'hole')
        .map((s) => s.id);
    return {
        atBar: fields.atBar,
        ...(fields.audition ? { audition: fields.audition } : {}),
        bufferPath: fields.bufferPath,
        clock: { ...fields.clock },
        ...(brokenHoleSlots.length > 0 ? { holeSlots: brokenHoleSlots } : {}),
        kind: 'run',
        senderId: fields.senderId,
        seq: fields.seq,
        ...(brokenStatuses.length > 0
            ? { slotStatuses: clampSlotStatuses(brokenStatuses) }
            : {}),
        ...(fields.song ? { song: fields.song } : {}),
        source: fields.source,
        ...(diff.staleSlots.length > 0
            ? { staleSlots: [...diff.staleSlots] }
            : {}),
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
    const { diff, slotStatuses } = plan;
    const { effectiveTargetSet, noopClaimIds, partialAppliedBySlot } = prepared;
    const unclaimedSlotIds = new Set(
        slotStatuses.filter((s) => s.reason === 'unclaimed').map((s) => s.id),
    );
    const committedClaims: string[] = [...noopClaimIds];
    for (const slotId of [
        ...diff.addedSlots,
        ...diff.updatedSlots,
        ...diff.unchangedSlots,
        ...diff.removedSlots,
    ]) {
        if (unclaimedSlotIds.has(slotId)) {
            continue;
        }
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
        const committedSlotSet = new Set(
            [
                ...diff.addedSlots,
                ...diff.updatedSlots,
                ...diff.unchangedSlots,
            ].filter((id) => !unclaimedSlotIds.has(id)),
        );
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
