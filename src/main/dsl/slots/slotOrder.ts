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
 * Numbers the `order` of every slot of `next`. Slots kept from `committed`
 * stay in their committed order, wherever the document has them, so no one
 * else's move changes what the kept ones play. Each slot in `fromDocument`
 * comes after the one before it in `documentIds`, and a kept slot the
 * document lacks after the one it followed.
 */
export function placeSlots(
    next: Map<string, CommittedSlot>,
    committed: ReadonlyMap<string, CommittedSlot>,
    documentIds: readonly string[],
    fromDocument: ReadonlySet<string>,
): void {
    const inDocument = new Set(documentIds);
    const inCommittedOrder = [...committed.values()]
        .filter(({ id }) => next.has(id))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map(({ id }) => id);
    const isKept = (id: string) => !fromDocument.has(id);
    const placed = inCommittedOrder.filter(
        (id) => isKept(id) && inDocument.has(id),
    );

    let before: string | null = null;
    for (const id of documentIds) {
        if (!next.has(id)) {
            continue;
        }
        if (fromDocument.has(id)) {
            placed.splice(
                before === null ? 0 : placed.indexOf(before) + 1,
                0,
                id,
            );
        }
        before = id;
    }

    let previous: string | null = null;
    let previousKept: string | null = null;
    for (const id of inCommittedOrder) {
        if (isKept(id) && !inDocument.has(id)) {
            const earliest =
                previousKept === null ? 0 : placed.indexOf(previousKept) + 1;
            const nextKept = placed.findIndex(
                (other, at) => at >= earliest && isKept(other),
            );
            const latest = nextKept === -1 ? placed.length : nextKept;
            const wanted = previous === null ? 0 : placed.indexOf(previous) + 1;
            placed.splice(Math.min(Math.max(wanted, earliest), latest), 0, id);
        }
        previous = id;
        previousKept = isKept(id) ? id : previousKept;
    }

    placed.forEach((id, order) => {
        next.set(id, { ...next.get(id)!, order });
    });
}
