import type { CommittedSlot } from '../slotRegistry';

/**
 * Snapshot pinning: retains in `nextCommitted` any deleted upstream `const` or
 * symbolic track/group/bus still referenced by a `StaleRunning` (or retained)
 * slot, and returns their IDs. Never pins a deleted mutating `statement` whose
 * mutation target is also read by live (non-retained) slots, so deleted
 * mutations cannot leak into updated tracks.
 */
export function pinDeletedDependencies(
    nextCommitted: Map<string, CommittedSlot>,
    retainedIds: ReadonlySet<string>,
    committedOf: (id: string) => CommittedSlot | undefined,
): string[] {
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
            const prevDep = committedOf(depId);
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
    return pinnedDeletedSlots;
}
