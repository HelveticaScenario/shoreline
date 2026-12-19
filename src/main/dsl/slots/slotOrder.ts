import type { PatchDocumentTree } from '@shoreline/lang';
import type { CommittedSlot } from '../slotRegistry';

/**
 * Topologically orders `slots` so every `const` appears before any slot whose
 * `hardDeps` reference it, preserving document `order` as tie-breaker.
 * Hoisted `function` declarations appearing later in the file do not delay
 * earlier readers (preventing WAR reordering of intervening mutations).
 */
export function topoOrderCommitted(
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
            if (depSlot.order > slot.order && depSlot.hoisted) {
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
 * Re-indexes `order` when any retained or pinned slot is absent from the
 * document, so relative order is preserved with zero `order` collisions.
 */
export function reindexAbsentSlots(
    nextCommitted: Map<string, CommittedSlot>,
    committed: ReadonlyMap<string, CommittedSlot>,
    orderById: ReadonlyMap<string, number>,
    runtimeSlots: readonly PatchDocumentTree['slots'][number][],
): void {
    const hasAbsentSlots = [...nextCommitted.keys()].some(
        (id) => !orderById.has(id),
    );
    if (hasAbsentSlots) {
        const prevOrdered = [...committed.values()].sort(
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
}
