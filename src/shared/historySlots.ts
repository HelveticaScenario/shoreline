import {
    diffSlotFacets,
    pairSlots,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchSlotNode,
} from '@shoreline/lang';
import { slotsOf } from './patchSlots';

/** A slot that only one of two texts has, or that they hold with other text. */
export type SlotChange =
    | { kind: 'added' | 'removed'; slot: PatchSlotNode }
    | {
          kind: 'changed';
          /** The slot in the newer text. */
          slot: PatchSlotNode;
          facets: readonly DirtySlotFacet[];
      };

/** The name a history shows for `slot`. */
export const slotNameOf = (slot: PatchSlotNode): string => slot.name ?? slot.id;

/**
 * How the slots of `afterText` differ from those of `beforeText`, each
 * changed slot with its changed facets: those of the newer text in order, then
 * those that are gone from it. Facet spans are offsets in `afterText`.
 */
export function slotChanges(
    beforeText: string,
    afterText: string,
    resolveParamName?: FacetParamResolver,
): SlotChange[] {
    const before = slotsOf(beforeText);
    const after = slotsOf(afterText);
    const pairs = pairSlots(before, after);
    const changes = after.flatMap((slot): SlotChange[] => {
        const old = pairs.get(slot);
        if (!old) {
            return [{ kind: 'added', slot }];
        }
        const { id, sourceText, span } = slot;
        return old.sourceText === sourceText
            ? []
            : [
                  {
                      facets: diffSlotFacets(
                          old.sourceText,
                          sourceText,
                          id,
                          span.start,
                          resolveParamName,
                      ),
                      kind: 'changed',
                      slot,
                  },
              ];
    });
    const gone = before.filter((slot) => !pairs.has(slot));
    return [
        ...changes,
        ...gone.map((slot) => ({ kind: 'removed' as const, slot })),
    ];
}
