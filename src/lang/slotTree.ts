import { oncePer } from './oncePer';
import type { ParseResult } from './parser';
import { patchSlots } from './slots/shapes';
import type { PatchDocumentTree } from './slots/types';
import { validateShorelineAst } from './validator';

export * from './slots/types';
export { slotPieces } from './slots/shapes';

/** The top-level slots of a parsed patch, built once per parse. */
export const buildPatchDocumentTree = oncePer(
    (parsed: ParseResult): PatchDocumentTree => {
        const slots = patchSlots(parsed);
        const byId = new Map(slots.map((slot) => [slot.id, slot]));
        return {
            byId,
            parsed,
            slots,
            source: parsed.source,
            transitiveHardDependencies: (slotId) => {
                const found = new Set<string>();
                const pending = [...(byId.get(slotId)?.deps.consts ?? [])];
                while (pending.length > 0) {
                    const id = pending.pop()!;
                    if (id !== slotId && !found.has(id)) {
                        found.add(id);
                        pending.push(...(byId.get(id)?.deps.consts ?? []));
                    }
                }
                return slots.flatMap(({ id }) => (found.has(id) ? [id] : []));
            },
            validation: validateShorelineAst(parsed),
        };
    },
);
