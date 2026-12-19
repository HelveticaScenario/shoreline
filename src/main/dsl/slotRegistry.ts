import {
    isTrackSlotKind,
    type PatchDocumentTree,
    type PatchSlotKind,
    type PatchSlotNode,
} from '@shoreline/lang';
import type {
    LiveSlotStatus,
    PatchUpdateDiff,
    SlotBlockReason,
    SlotStatusEntry,
} from '../../shared/dsl/slotTypes';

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
    /** Exact validated `.sl2` source slice of this slot when it last committed. */
    readonly sourceText: string;
    readonly version: number;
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
    /** True when the candidate merge changes at least one committed slot (or removes one). */
    readonly hasChanges: boolean;
    /** Ordered committed slots ready to assemble into a canonical `.sl2` program. */
    readonly orderedCommitted: readonly CommittedSlot[];
}

interface BlockInfo {
    reason: SlotBlockReason;
    message?: string;
    blockers?: string[];
}

function isSharedUpstreamKind(kind: PatchSlotKind): boolean {
    return kind === 'const' || kind === 'statement';
}

function symbolicDepsOf(slot: PatchSlotNode): string[] {
    const out = new Set<string>();
    if (slot.deps.groupParent) {
        out.add(slot.deps.groupParent);
    }
    for (const id of slot.deps.busSends) {
        out.add(id);
    }
    for (const id of slot.deps.trackTaps) {
        out.add(id);
    }
    return [...out];
}

const HOISTED_FN_RE = /^(?:async\s+)?function(?:\s*\*|\s|\()/;

/**
 * Topologically orders `slots` so every `const` appears before any slot whose
 * `hardDeps` reference it, preserving document `order` as tie-breaker.
 * Hoisted `function` declarations appearing later in the file do not delay
 * earlier readers (preventing WAR reordering of intervening mutations).
 */
function topoOrderCommitted(
    slots: ReadonlyMap<string, CommittedSlot>,
): CommittedSlot[] {
    const byOrder = [...slots.values()].sort(
        (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    );
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();

    for (const slot of byOrder) {
        inDegree.set(slot.id, 0);
        dependents.set(slot.id, []);
    }
    for (const slot of byOrder) {
        for (const dep of slot.hardDeps) {
            const depSlot = slots.get(dep);
            if (!depSlot || dep === slot.id) {
                continue;
            }
            if (
                depSlot.order > slot.order &&
                HOISTED_FN_RE.test(depSlot.sourceText.trimStart())
            ) {
                continue;
            }
            inDegree.set(slot.id, (inDegree.get(slot.id) ?? 0) + 1);
            dependents.get(dep)!.push(slot.id);
        }
    }

    const ready = byOrder.filter((s) => (inDegree.get(s.id) ?? 0) === 0);
    const result: CommittedSlot[] = [];
    const emitted = new Set<string>();

    while (ready.length > 0) {
        ready.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
        const next = ready.shift()!;
        if (emitted.has(next.id)) {
            continue;
        }
        emitted.add(next.id);
        result.push(next);
        for (const depId of dependents.get(next.id) ?? []) {
            const deg = (inDegree.get(depId) ?? 1) - 1;
            inDegree.set(depId, deg);
            if (deg === 0) {
                const depSlot = slots.get(depId);
                if (depSlot) {
                    ready.push(depSlot);
                }
            }
        }
    }

    // Append any remaining cycle members deterministically so nothing is dropped.
    for (const slot of byOrder) {
        if (!emitted.has(slot.id)) {
            result.push(slot);
        }
    }
    return result;
}

/**
 * Holds the last-good committed `.sl2` slot snapshots for one patch buffer,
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
     * mutating this registry until `commit()` is called.
     */
    planMerge(
        tree: PatchDocumentTree,
        runtimeErrors: ReadonlyMap<string, string> = new Map(),
        targetSlotIds?: ReadonlySet<string>,
    ): SlotMergePlan {
        const runtimeSlots = tree.slots.filter((s) => s.kind !== 'type');
        const orderById = new Map<string, number>();
        runtimeSlots.forEach((slot, idx) => orderById.set(slot.id, idx));

        const blocked = new Map<string, BlockInfo>();

        // 1. Seed static syntax, validation, upstream, and runtime errors.
        for (const slot of runtimeSlots) {
            if (slot.validity === 'syntax_error') {
                blocked.set(slot.id, {
                    message: slot.diagnostics[0]?.message,
                    reason: 'syntax_error',
                });
            } else if (slot.validity === 'validation_error') {
                blocked.set(slot.id, {
                    message: slot.diagnostics[0]?.message,
                    reason: 'validation_error',
                });
            } else if (slot.validity === 'upstream_error') {
                blocked.set(slot.id, {
                    blockers: [...slot.upstreamBlockers],
                    message: `Blocked by upstream error in ${slot.upstreamBlockers.join(', ')}`,
                    reason: 'upstream_error',
                });
            } else {
                const rtErr = runtimeErrors.get(slot.id);
                if (rtErr !== undefined) {
                    blocked.set(slot.id, {
                        message: rtErr,
                        reason: 'runtime_error',
                    });
                }
            }
        }

        // Propagate runtime errors forward along hard `const` dependency edges.
        for (const failedId of runtimeErrors.keys()) {
            for (const depId of tree.transitiveHardDependents(failedId)) {
                if (!blocked.has(depId)) {
                    blocked.set(depId, {
                        blockers: [failedId],
                        message: `Blocked by upstream runtime error in ${failedId}`,
                        reason: 'upstream_error',
                    });
                }
            }
        }

        // Build reverse hard-dep map of previously committed snapshots once so
        // mid-edit broken tracks still link to their previously depended `const`s.
        const committedRev = new Map<string, string[]>();
        for (const snap of this.committed.values()) {
            for (const dep of snap.hardDeps) {
                let list = committedRev.get(dep);
                if (!list) {
                    list = [];
                    committedRev.set(dep, list);
                }
                list.push(snap.id);
            }
        }
        const committedDependentsOf = (constId: string): string[] => {
            const out: string[] = [];
            const visited = new Set<string>([constId]);
            const stack = [...(committedRev.get(constId) ?? [])];
            while (stack.length > 0) {
                const cur = stack.pop()!;
                if (visited.has(cur)) {
                    continue;
                }
                visited.add(cur);
                out.push(cur);
                for (const next of committedRev.get(cur) ?? []) {
                    if (!visited.has(next)) {
                        stack.push(next);
                    }
                }
            }
            return out;
        };

        // 2. Scope filtering (for multiplayer claimed-track runs):
        // Pull in any *uncommitted* upstream `const`/`statement` required by
        // targeted slots (so a newly introduced binding referenced by a
        // targeted track isn't undefined), while keeping already-committed
        // upstream slots and downstream tracks at their last-good committed
        // snapshots unless explicitly targeted — so another peer's uncommitted
        // edits are never silently applied.
        if (targetSlotIds) {
            const allowedIds = new Set<string>(targetSlotIds);
            for (const id of targetSlotIds) {
                for (const up of tree.transitiveHardDependencies(id)) {
                    if (!this.committed.has(up)) {
                        allowedIds.add(up);
                    }
                }
            }
            for (const slot of runtimeSlots) {
                if (!allowedIds.has(slot.id) && !blocked.has(slot.id)) {
                    blocked.set(slot.id, { reason: 'unclaimed' });
                }
            }
        }

        // 3 & 4. Coupled fixed-point loop:
        // - Atomic `const`-cone invariant: editing a `const` updates all valid
        //   dependents together and blocks the cone if any dependent is errored.
        // - Symbolic mixer target invariant: no non-blocked slot (track, `const`,
        //   or global call) may tap/send/route into a brand-new broken (`Hole`) track.
        let changed = true;
        while (changed) {
            changed = false;

            const liveTrackIds = new Set<string>();
            for (const slot of runtimeSlots) {
                if (!isTrackSlotKind(slot.kind)) {
                    continue;
                }
                if (!blocked.has(slot.id) || this.committed.has(slot.id)) {
                    liveTrackIds.add(slot.id);
                }
            }

            for (const slot of runtimeSlots) {
                if (blocked.has(slot.id)) {
                    continue;
                }
                const missing = symbolicDepsOf(slot).filter(
                    (targetId) => !liveTrackIds.has(targetId),
                );
                if (missing.length > 0) {
                    blocked.set(slot.id, {
                        blockers: missing,
                        message: `Blocked by unresolved track/bus/group ${missing.join(', ')}`,
                        reason: 'upstream_error',
                    });
                    if (isSharedUpstreamKind(slot.kind)) {
                        for (const depId of tree.transitiveHardDependents(
                            slot.id,
                        )) {
                            if (!blocked.has(depId)) {
                                blocked.set(depId, {
                                    blockers: [slot.id],
                                    message: `Blocked by upstream error in ${slot.id}`,
                                    reason: 'upstream_error',
                                });
                            }
                        }
                    }
                    changed = true;
                }
            }

            for (const slot of runtimeSlots) {
                if (!isSharedUpstreamKind(slot.kind) || blocked.has(slot.id)) {
                    continue;
                }
                const prev = this.committed.get(slot.id);
                const constChanged =
                    !prev || prev.sourceText !== slot.sourceText;
                if (!constChanged) {
                    continue;
                }
                const dependents = [
                    ...new Set([
                        ...tree.transitiveHardDependents(slot.id),
                        ...committedDependentsOf(slot.id).filter((id) =>
                            tree.byId.has(id),
                        ),
                    ]),
                ];
                const erroredDependents = dependents.filter((depId) => {
                    const info = blocked.get(depId);
                    return info !== undefined && info.reason !== 'unclaimed';
                });
                if (erroredDependents.length > 0) {
                    const names = erroredDependents
                        .map((id) => tree.byId.get(id)?.name ?? id)
                        .join(', ');
                    blocked.set(slot.id, {
                        blockers: erroredDependents,
                        message: `Cannot update \`${slot.name ?? slot.id}\` while dependent ${names} has errors`,
                        reason: 'blocked_by_dependent',
                    });
                    for (const depId of dependents) {
                        if (!blocked.has(depId)) {
                            blocked.set(depId, {
                                blockers: [slot.id],
                                message: `Held while \`${slot.name ?? slot.id}\` is blocked by errored dependent ${names}`,
                                reason: 'upstream_error',
                            });
                        }
                    }
                    changed = true;
                }
            }
        }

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
                    id: slot.id,
                    kind: slot.kind,
                    ...(slot.mutatedConsts && slot.mutatedConsts.length > 0
                        ? { mutatedConsts: [...slot.mutatedConsts] }
                        : {}),
                    name: slot.name,
                    order,
                    sourceText: slot.sourceText,
                    symbolicDeps: symbolicDepsOf(slot),
                    version: sameText ? prev.version : (prev?.version ?? 0) + 1,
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
            } else if (prev) {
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

        // 5b. Scoped runs never delete previously committed slots outside `targetSlotIds`
        // (e.g. another peer mid-edit renaming or temporarily deleting their track).
        if (targetSlotIds !== undefined) {
            for (const [prevId, prevSnap] of this.committed) {
                if (nextCommitted.has(prevId) || targetSlotIds.has(prevId)) {
                    continue;
                }
                nextCommitted.set(prevId, prevSnap);
                retainedIds.add(prevId);
                unchangedSlots.push(prevId);
            }
        }

        // 6. Snapshot Pinning: retain any deleted upstream `const` or symbolic
        // track/group/bus still referenced by a `StaleRunning` (or retained) slot.
        // Never pin a deleted mutating `statement` whose mutation target is also
        // read by live (non-retained) slots, so deleted mutations cannot leak
        // into updated tracks.
        const liveReadConsts = new Set<string>();
        const liveStack: string[] = [];
        for (const [id, snap] of nextCommitted) {
            if (!retainedIds.has(id)) {
                liveStack.push(...snap.hardDeps);
            }
        }
        while (liveStack.length > 0) {
            const id = liveStack.pop()!;
            if (liveReadConsts.has(id)) {
                continue;
            }
            liveReadConsts.add(id);
            const depSnap = nextCommitted.get(id);
            if (depSnap) {
                liveStack.push(...depSnap.hardDeps);
            }
        }

        const pinnedDeletedSlots: string[] = [];
        const pinQueue = [...retainedIds];
        const pinnedVisited = new Set<string>(retainedIds);
        while (pinQueue.length > 0) {
            const curId = pinQueue.pop()!;
            const cur = nextCommitted.get(curId);
            if (!cur) {
                continue;
            }
            for (const depId of [...cur.hardDeps, ...cur.symbolicDeps]) {
                if (nextCommitted.has(depId) || pinnedVisited.has(depId)) {
                    continue;
                }
                const prevDep = this.committed.get(depId);
                if (!prevDep) {
                    continue;
                }
                if (
                    prevDep.kind === 'statement' &&
                    prevDep.mutatedConsts?.some((targetId) =>
                        liveReadConsts.has(targetId),
                    )
                ) {
                    continue;
                }
                nextCommitted.set(depId, prevDep);
                pinnedDeletedSlots.push(depId);
                pinnedVisited.add(depId);
                pinQueue.push(depId);
            }
        }

        // Re-index `order` when any retained/pinned slot is absent from `tree`
        // so relative order is preserved with zero `order` collisions.
        const hasAbsentSlots = [...nextCommitted.keys()].some(
            (id) => !orderById.has(id),
        );
        if (hasAbsentSlots) {
            const prevOrdered = [...this.committed.values()].sort(
                (a, b) => a.order - b.order || a.id.localeCompare(b.id),
            );
            const leading: CommittedSlot[] = [];
            const afterBySurvivor = new Map<string, CommittedSlot[]>();
            let lastSurvivorId: string | null = null;
            for (const prev of prevOrdered) {
                if (!nextCommitted.has(prev.id)) {
                    continue;
                }
                if (orderById.has(prev.id)) {
                    lastSurvivorId = prev.id;
                } else {
                    const snap = nextCommitted.get(prev.id)!;
                    if (lastSurvivorId === null) {
                        leading.push(snap);
                    } else {
                        let bucket = afterBySurvivor.get(lastSurvivorId);
                        if (!bucket) {
                            bucket = [];
                            afterBySurvivor.set(lastSurvivorId, bucket);
                        }
                        bucket.push(snap);
                    }
                }
            }
            const merged: CommittedSlot[] = [...leading];
            for (const slot of runtimeSlots) {
                const snap = nextCommitted.get(slot.id);
                if (!snap) {
                    continue;
                }
                merged.push(snap);
                const trailing = afterBySurvivor.get(slot.id);
                if (trailing) {
                    merged.push(...trailing);
                }
            }
            merged.forEach((snap, idx) => {
                nextCommitted.set(snap.id, { ...snap, order: idx });
            });
        }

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
        const hasChanges =
            addedSlots.length > 0 ||
            updatedSlots.length > 0 ||
            removedSlots.length > 0;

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
            hasChanges,
            isComplete,
            nextCommitted,
            orderedCommitted,
            slotStatuses,
        };
    }
}

/**
 * Joins `orderedCommitted` into a canonical runnable `.sl2` program string.
 */
export function assembleCommittedSource(
    orderedCommitted: readonly CommittedSlot[],
): string {
    return orderedCommitted.map((slot) => slot.sourceText).join('\n');
}
