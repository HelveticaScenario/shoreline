import type { PatchSlotNode } from '@shoreline/lang';
import { isStable, slotsIn } from '../slotSplice';

/**
 * The name a song gives `slot`, as History facets show it (`bass`,
 * `$setTempo`), or null for a slot no name picks out in every text.
 */
export function songSlotName(slot: PatchSlotNode): string | null {
    if (!isStable(slot)) {
        return null;
    }
    return slot.name ?? slot.id.slice(slot.id.indexOf(':') + 1);
}

/** The text read last and its slots, which the editor and a cue read again and again. */
let last: { text: string; slots: ReadonlyMap<string, PatchSlotNode> } | null =
    null;

/** The named slots of `text` by their song names, the first of each name. */
export function songSlotsOf(text: string): ReadonlyMap<string, PatchSlotNode> {
    if (last?.text === text) {
        return last.slots;
    }
    const slots = new Map<string, PatchSlotNode>();
    for (const slot of slotsIn(text)) {
        const name = songSlotName(slot);
        if (name !== null && !slots.has(name)) {
            slots.set(name, slot);
        }
    }
    last = { slots, text };
    return slots;
}
