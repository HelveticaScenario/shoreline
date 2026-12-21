import type { PatchDocumentTree, PatchSlotKind } from '@shoreline/lang';
import {
    symbolicDepsOf,
    type PatchUpdateDiff,
} from '../../shared/dsl/slotTypes';
import { reindexAbsentSlots, topoOrderCommitted } from './slots/slotOrder';

export type { PatchUpdateDiff };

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
    readonly diff: PatchUpdateDiff;
    /** True when every slot plays its text in the tree the plan merged. */
    readonly isComplete: boolean;
    /** Ordered committed slots ready to assemble into a canonical patch program. */
    readonly orderedCommitted: readonly CommittedSlot[];
}

/**
 * The slot snapshots one patch buffer last committed. A scoped merge takes
 * only its target slots from the document and keeps every other slot as it
 * last committed, so one performer's update never carries another's edits.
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
     * Plans the merge of `tree` onto the committed snapshots without changing
     * them. With `targetSlotIds`, only those slots and the uncommitted
     * `const`s they read come from `tree`; every other slot keeps its
     * committed snapshot, and committed slots `tree` lacks stay.
     */
    planMerge(
        tree: PatchDocumentTree,
        targetSlotIds?: ReadonlySet<string>,
    ): SlotMergePlan {
        const runtimeSlots = tree.slots.filter((s) => s.kind !== 'type');
        const orderById = new Map<string, number>();
        runtimeSlots.forEach((slot, idx) => orderById.set(slot.id, idx));

        let allowed: ReadonlySet<string> | null = null;
        if (targetSlotIds) {
            const ids = new Set(targetSlotIds);
            for (const id of targetSlotIds) {
                for (const up of tree.transitiveHardDependencies(id)) {
                    if (!this.committed.has(up)) {
                        ids.add(up);
                    }
                }
            }
            allowed = ids;
        }

        const nextCommitted = new Map<string, CommittedSlot>();
        const addedSlots: string[] = [];
        const updatedSlots: string[] = [];
        const unchangedSlots: string[] = [];
        let isComplete = true;

        for (const slot of runtimeSlots) {
            const prev = this.committed.get(slot.id);
            const order = orderById.get(slot.id) ?? 0;
            if (allowed && !allowed.has(slot.id)) {
                if (prev) {
                    nextCommitted.set(slot.id, { ...prev, order });
                    unchangedSlots.push(slot.id);
                }
                if (prev?.sourceText !== slot.sourceText) {
                    isComplete = false;
                }
                continue;
            }
            nextCommitted.set(slot.id, {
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
            });
            if (!prev) {
                addedSlots.push(slot.id);
            } else if (prev.sourceText === slot.sourceText) {
                unchangedSlots.push(slot.id);
            } else {
                updatedSlots.push(slot.id);
            }
        }

        if (allowed) {
            for (const [prevId, prevSnap] of this.committed) {
                if (!nextCommitted.has(prevId) && !allowed.has(prevId)) {
                    nextCommitted.set(prevId, prevSnap);
                    unchangedSlots.push(prevId);
                    isComplete = false;
                }
            }
        }
        reindexAbsentSlots(
            nextCommitted,
            this.committed,
            orderById,
            runtimeSlots,
        );

        const removedSlots = [...this.committed.keys()].filter(
            (id) => !nextCommitted.has(id),
        );

        return {
            diff: { addedSlots, removedSlots, unchangedSlots, updatedSlots },
            isComplete,
            nextCommitted,
            orderedCommitted: topoOrderCommitted(nextCommitted),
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
