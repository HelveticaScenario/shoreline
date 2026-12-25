import {
    type PatchDocumentTree,
    readPatchTree,
    type SourceSpan,
} from '@shoreline/lang';

/** A text read as a patch. */
export interface Patch {
    readonly source: string;
    readonly tree: PatchDocumentTree;
    /** Where it does not parse. */
    readonly broken: readonly SourceSpan[];
}

/** Reads `source`, whatever in it does not parse. */
export function readPatch(source: string): Patch {
    const tree = readPatchTree(source);
    return { broken: tree.parsed.broken, source, tree };
}
