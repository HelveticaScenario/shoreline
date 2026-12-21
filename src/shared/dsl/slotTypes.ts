import type { PatchSlotNode } from '@shoreline/lang';

export interface PatchUpdateDiff {
    readonly addedSlots: readonly string[];
    readonly updatedSlots: readonly string[];
    readonly unchangedSlots: readonly string[];
    readonly removedSlots: readonly string[];
}

/**
 * The mixer slot IDs `slot` references symbolically (group parent, bus sends,
 * track taps), each once.
 */
export function symbolicDepsOf(slot: PatchSlotNode): string[] {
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
