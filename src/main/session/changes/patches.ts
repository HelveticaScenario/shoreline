import type { PatchDocumentTree, SourceSpan } from '@shoreline/lang';
import { parseTree } from '../hostSlotTree';

/** A text read as a patch. */
export interface Patch {
    readonly source: string;
    readonly tree: PatchDocumentTree;
    /** Where it does not parse. */
    readonly broken: readonly SourceSpan[];
}

const KEPT = 16;
const kept = new Map<string, Patch>();

/** Reads `source`, once for as long as it is in use. */
export function readPatch(source: string): Patch {
    let patch = kept.get(source);
    if (patch) {
        kept.delete(source);
    } else {
        const tree = parseTree(source);
        const broken = tree.slots.flatMap((slot) =>
            slot.broken ? [slot.span] : [],
        );
        patch = { broken, source, tree };
    }
    kept.set(source, patch);
    if (kept.size > KEPT) {
        kept.delete(kept.keys().next().value!);
    }
    return patch;
}
