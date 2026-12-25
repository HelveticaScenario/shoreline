import { keepingLast } from './keepingLast';
import { oncePer } from './oncePer';
import { parseShoreline, type ParseResult } from './parser';
import { patchSlots } from './slots/shapes';
import type { PatchDocumentTree } from './slots/types';
import { validateShorelineAst } from './validator';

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
            validation: validateShorelineAst(parsed),
        };
    },
);

/**
 * The top-level slots of `source`, whatever in it does not parse. Texts read
 * lately are kept apart from the parse cache, which holds the open patches.
 */
export const readPatchTree = keepingLast(16, (source) =>
    buildPatchDocumentTree(parseShoreline(source, { cache: false })),
);
