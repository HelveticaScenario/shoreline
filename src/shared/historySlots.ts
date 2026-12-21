import {
    buildPatchDocumentTree,
    diffSlotFacets,
    parseShoreline,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchSlotNode,
} from '@shoreline/lang';

/** A slot of the newer text that the older one lacks, or holds with other text. */
export type SlotChange =
    | { kind: 'added'; slot: PatchSlotNode }
    | {
          kind: 'changed';
          slot: PatchSlotNode;
          facets: readonly DirtySlotFacet[];
      };

export interface SlotChanges {
    /** The older text's slots, in order. */
    before: PatchSlotNode[];
    /** The newer text's slots, by id, in order. */
    after: ReadonlyMap<string, PatchSlotNode>;
    /** The newer text's added and changed slots, in order. */
    changes: SlotChange[];
}

/** The slots of `source` history compares: all but type declarations, which make no sound. */
export const slotsOf = (source: string): PatchSlotNode[] =>
    buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    ).slots.filter((slot) => slot.kind !== 'type');

/** The name a history shows for `slot`. */
export const slotNameOf = (slot: PatchSlotNode): string => slot.name ?? slot.id;

/**
 * How the slots of `afterText` differ from those of `beforeText`, each
 * changed slot with its changed facets; facet spans are offsets in `afterText`.
 */
export function slotChanges(
    beforeText: string,
    afterText: string,
    resolveParamName?: FacetParamResolver,
): SlotChanges {
    const before = slotsOf(beforeText);
    const after = new Map(slotsOf(afterText).map((slot) => [slot.id, slot]));
    const beforeById = new Map(before.map((slot) => [slot.id, slot]));
    const changes: SlotChange[] = [];
    for (const slot of after.values()) {
        const old = beforeById.get(slot.id);
        if (!old) {
            changes.push({ kind: 'added', slot });
        } else if (old.sourceText !== slot.sourceText) {
            changes.push({
                kind: 'changed',
                slot,
                facets: diffSlotFacets(
                    old.sourceText,
                    slot.sourceText,
                    slot.id,
                    slot.span.start,
                    resolveParamName,
                ),
            });
        }
    }
    return { after, before, changes };
}
