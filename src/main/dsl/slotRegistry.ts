import type { PatchDocumentTree, PatchSlotKind } from '@shoreline/lang';
import {
    symbolicDepsOf,
    type LiveSlotStatus,
    type PatchUpdateDiff,
    type SlotBlockReason,
    type SlotStatusEntry,
} from '../../shared/dsl/slotTypes';
import { blockSlots } from './slots/slotBlocking';
import { reindexAbsentSlots, topoOrderCommitted } from './slots/slotOrder';
import { pinDeletedDependencies } from './slots/snapshotPinning';
import { swallowedSlots } from './slots/swallowedSlots';

export type {
    LiveSlotStatus,
    PatchUpdateDiff,
    SlotBlockReason,
    SlotStatusEntry,
};

export interface CommittedSlot {
    readonly id: string;
    readonly kind: PatchSlotKind;
    readonly name: string | null;
    /** Exact validated source slice of this slot when it last committed. */
    readonly sourceText: string;
    /** True for a hoisted `function` declaration. */
    readonly hoisted?: boolean;
    /** Hard upstream `const` slot IDs this committed snapshot depends on. */
    readonly hardDeps: readonly string[];
    /** Upstream `const`/declaration slot IDs mutated by this snapshot (if any). */
    readonly mutatedConsts?: readonly string[];
    /** Symbolic mixer slot IDs (`trackTaps`, `groupParent`, `busSends`) this snapshot references. */
    readonly symbolicDeps: readonly string[];
    /** Tie-breaker source index from when the slot was last seen in the document. */
    readonly order: number;
}

export interface SlotMergePlan {
    readonly nextCommitted: ReadonlyMap<string, CommittedSlot>;
    readonly slotStatuses: readonly SlotStatusEntry[];
    readonly diff: PatchUpdateDiff;
    /** True when every non-type slot in `tree` is synced and no slots are stale, hole, or pinned. */
    readonly isComplete: boolean;
    /** Ordered committed slots ready to assemble into a canonical patch program. */
    readonly orderedCommitted: readonly CommittedSlot[];
}

/**
 * Holds the last-good committed slot snapshots for one patch buffer,
 * enforcing upstream error propagation, atomic `const`-cone commits, and
 * ref-counted snapshot pinning so broken or deleted slots never orphan cables
 * or block unrelated live tracks.
 */
export class SlotRegistry {
    private committed = new Map<string, CommittedSlot>();

    /** Current committed snapshots, read-only. */
    get snapshots(): ReadonlyMap<string, CommittedSlot> {
        return this.committed;
    }

    /** Replace committed snapshots after a merged patch succeeds validation. */
    commit(next: ReadonlyMap<string, CommittedSlot>): void {
        this.committed = new Map(next);
    }

    /** Clear all committed snapshots (e.g. on buffer switch or stop). */
    clear(): void {
        this.committed.clear();
    }

    /**
     * Plans how to merge `tree` (plus any per-slot runtime/validation errors in
     * `runtimeErrors`) against the currently committed snapshots without
     * mutating this registry until `commit()` is called. A slot in
     * `failingSnapshots` has a committed snapshot that throws when run, so it
     * is never held or pinned: blocked, it becomes a hole.
     */
    planMerge(
        tree: PatchDocumentTree,
        runtimeErrors: ReadonlyMap<string, string> = new Map(),
        targetSlotIds?: ReadonlySet<string>,
        failingSnapshots: ReadonlySet<string> = new Set(),
    ): SlotMergePlan {
        const committedOf = (id: string): CommittedSlot | undefined =>
            failingSnapshots.has(id) ? undefined : this.committed.get(id);
        const runtimeSlots = tree.slots.filter((s) => s.kind !== 'type');
        const orderById = new Map<string, number>();
        runtimeSlots.forEach((slot, idx) => orderById.set(slot.id, idx));

        const blocked = blockSlots(
            tree,
            runtimeSlots,
            this.committed,
            committedOf,
            runtimeErrors,
            targetSlotIds,
        );

        // 5. Build nextCommitted + SlotStatusEntry list.
        const nextCommitted = new Map<string, CommittedSlot>();
        const slotStatuses: SlotStatusEntry[] = [];
        const addedSlots: string[] = [];
        const updatedSlots: string[] = [];
        const unchangedSlots: string[] = [];
        const staleSlots: string[] = [];
        const holeSlots: string[] = [];
        const retainedIds = new Set<string>();

        for (const slot of runtimeSlots) {
            const block = blocked.get(slot.id);
            const prev = this.committed.get(slot.id);
            const order = orderById.get(slot.id) ?? 0;

            if (!block) {
                const sameText = prev && prev.sourceText === slot.sourceText;
                const snap: CommittedSlot = {
                    hardDeps: [...slot.deps.consts],
                    ...(slot.hoisted ? { hoisted: true } : {}),
                    id: slot.id,
                    kind: slot.kind,
                    ...(slot.mutatedConsts && slot.mutatedConsts.length > 0
                        ? { mutatedConsts: [...slot.mutatedConsts] }
                        : {}),
                    name: slot.name,
                    order,
                    sourceText: slot.sourceText,
                    symbolicDeps: symbolicDepsOf(slot),
                };
                nextCommitted.set(slot.id, snap);
                slotStatuses.push({
                    id: slot.id,
                    kind: slot.kind,
                    name: slot.name,
                    status: 'synced',
                });
                if (!prev) {
                    addedSlots.push(slot.id);
                } else if (sameText) {
                    unchangedSlots.push(slot.id);
                } else {
                    updatedSlots.push(slot.id);
                }
            } else if (prev && !failingSnapshots.has(slot.id)) {
                nextCommitted.set(slot.id, { ...prev, order });
                retainedIds.add(slot.id);
                if (block.reason === 'unclaimed') {
                    unchangedSlots.push(slot.id);
                } else {
                    staleSlots.push(slot.id);
                }
                slotStatuses.push({
                    blockers: block.blockers,
                    id: slot.id,
                    kind: slot.kind,
                    message: block.message,
                    name: slot.name,
                    reason: block.reason,
                    status:
                        block.reason === 'unclaimed'
                            ? 'synced'
                            : 'stale_running',
                });
            } else {
                holeSlots.push(slot.id);
                slotStatuses.push({
                    blockers: block.blockers,
                    id: slot.id,
                    kind: slot.kind,
                    message: block.message,
                    name: slot.name,
                    reason: block.reason,
                    status: 'hole',
                });
            }
        }

        // 5b. A committed slot missing from the document where broken text now
        // is may sit inside that text, so it holds until the text parses.
        for (const [id, brokenId] of swallowedSlots(
            runtimeSlots,
            this.committed,
            orderById,
        )) {
            const prev = committedOf(id);
            if (!prev || nextCommitted.has(id)) {
                continue;
            }
            nextCommitted.set(id, prev);
            retainedIds.add(id);
            staleSlots.push(id);
            slotStatuses.push({
                blockers: [brokenId],
                id,
                kind: prev.kind,
                message: 'Held until the text around it parses',
                name: prev.name,
                reason: 'syntax_error',
                status: 'stale_running',
            });
        }

        // 5c. Scoped runs never delete previously committed slots outside `targetSlotIds`
        // (e.g. another peer mid-edit renaming or temporarily deleting their track).
        if (targetSlotIds !== undefined) {
            for (const [prevId, prevSnap] of this.committed) {
                if (
                    nextCommitted.has(prevId) ||
                    targetSlotIds.has(prevId) ||
                    failingSnapshots.has(prevId)
                ) {
                    continue;
                }
                nextCommitted.set(prevId, prevSnap);
                retainedIds.add(prevId);
                unchangedSlots.push(prevId);
            }
        }

        const pinnedDeletedSlots = pinDeletedDependencies(
            nextCommitted,
            retainedIds,
            committedOf,
        );
        reindexAbsentSlots(
            nextCommitted,
            this.committed,
            orderById,
            runtimeSlots,
        );

        // Compute truly removed slots (were committed, now neither active nor pinned).
        const removedSlots: string[] = [];
        for (const prevId of this.committed.keys()) {
            if (!nextCommitted.has(prevId)) {
                removedSlots.push(prevId);
            }
        }

        const orderedCommitted = topoOrderCommitted(nextCommitted);
        const isComplete =
            staleSlots.length === 0 &&
            holeSlots.length === 0 &&
            pinnedDeletedSlots.length === 0 &&
            !slotStatuses.some((s) => s.reason === 'unclaimed');

        return {
            diff: {
                addedSlots,
                holeSlots,
                pinnedDeletedSlots,
                removedSlots,
                staleSlots,
                unchangedSlots,
                updatedSlots,
            },
            isComplete,
            nextCommitted,
            orderedCommitted,
            slotStatuses,
        };
    }
}

/**
 * Separates slots in an assembled program. The `;` ends a slot written
 * without one, so a following slot that starts with `(`, `[` or a template
 * never continues it, whichever slots hold or drop out between them.
 */
const SLOT_SEPARATOR = '\n;\n';

/** Where one slot's text sits in an assembled program. */
export interface AssembledSlotRange {
    readonly id: string;
    readonly start: number;
    readonly end: number;
}

/** The range of every slot of `slots` in `assembleCommittedSource(slots)`. */
export function assembledSlotRanges(
    slots: readonly Pick<CommittedSlot, 'id' | 'sourceText'>[],
): AssembledSlotRange[] {
    const ranges: AssembledSlotRange[] = [];
    let cursor = 0;
    for (const slot of slots) {
        if (ranges.length > 0) {
            cursor += SLOT_SEPARATOR.length;
        }
        ranges.push({
            end: cursor + slot.sourceText.length,
            id: slot.id,
            start: cursor,
        });
        cursor += slot.sourceText.length;
    }
    return ranges;
}

/**
 * Joins `orderedCommitted` into a canonical runnable patch string.
 */
export function assembleCommittedSource(
    orderedCommitted: readonly Pick<CommittedSlot, 'sourceText'>[],
): string {
    return orderedCommitted.map((slot) => slot.sourceText).join(SLOT_SEPARATOR);
}

/** Joins `snapshots` in source order into a canonical runnable patch string. */
export function assembleSnapshots(
    snapshots: ReadonlyMap<string, CommittedSlot>,
): string {
    return assembleCommittedSource(
        [...snapshots.values()].sort((a, b) => a.order - b.order),
    );
}
