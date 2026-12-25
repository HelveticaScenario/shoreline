/** A slot of a patch and its text. */
interface AssembledSlot {
    readonly id: string;
    readonly sourceText: string;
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
    slots: readonly AssembledSlot[],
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
    orderedCommitted: readonly Pick<AssembledSlot, 'sourceText'>[],
): string {
    return orderedCommitted.map((slot) => slot.sourceText).join(SLOT_SEPARATOR);
}
