import { keepingLast } from './keepingLast';
import { oncePer } from './oncePer';
import { parseShoreline, type ParseResult } from './parser';
import { patchSlots, type SlotPiece, slotPieces } from './slots/shapes';
import type { PatchDocumentTree } from './slots/types';

export * from './slots/types';
export { slotPieces } from './slots/shapes';

/** The top-level slots of a parsed patch, built once per parse. */
export const buildPatchDocumentTree = oncePer(
    (parsed: ParseResult): PatchDocumentTree => {
        const slots = patchSlots(parsed);
        return {
            byId: new Map(slots.map((slot) => [slot.id, slot])),
            parsed,
            slots,
            source: parsed.source,
        };
    },
);

/**
 * Texts read lately, which are kept apart from the parse cache: that holds the
 * open patches.
 */
const parsedLately = keepingLast(16, (source) =>
    parseShoreline(source, { cache: false }),
);

/** The top-level slots of `source`, whatever in it does not parse. */
export const readPatchTree = (source: string): PatchDocumentTree =>
    buildPatchDocumentTree(parsedLately(source));

/** Where those are, which takes no more than parsing it. */
export const readPieces = (source: string): readonly SlotPiece[] =>
    slotPieces(parsedLately(source));
