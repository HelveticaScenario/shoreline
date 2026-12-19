import type { PatchDocumentTree } from '@shoreline/lang';
import type { CommittedSlot } from '../slotRegistry';

/**
 * The committed slots `runtimeSlots` no longer has that sat where one of its
 * broken slots now is, each with that broken slot's ID. Broken text can hold
 * the slots after it, so such a slot may still be in the document, and is
 * held rather than removed while the text around it does not parse.
 */
export function swallowedSlots(
    runtimeSlots: readonly PatchDocumentTree['slots'][number][],
    committed: ReadonlyMap<string, CommittedSlot>,
    orderById: ReadonlyMap<string, number>,
): Map<string, string> {
    const out = new Map<string, string>();
    if (!runtimeSlots.some((slot) => slot.broken !== null)) {
        return out;
    }
    const prevOrdered = [...committed.values()].sort(
        (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    );
    // The index in `runtimeSlots` of each committed slot's nearest surviving
    // slot at or before it.
    const before: number[] = [];
    let last = -1;
    for (const slot of prevOrdered) {
        last = orderById.get(slot.id) ?? last;
        before.push(last);
    }
    let next = runtimeSlots.length;
    for (let i = prevOrdered.length - 1; i >= 0; i--) {
        const slot = prevOrdered[i];
        const index = orderById.get(slot.id);
        if (index !== undefined) {
            next = index;
            continue;
        }
        // The broken text may be the surviving slot before it or any after.
        for (let j = Math.max(before[i], 0); j < next; j++) {
            if (runtimeSlots[j].broken !== null) {
                out.set(slot.id, runtimeSlots[j].id);
                break;
            }
        }
    }
    return out;
}
