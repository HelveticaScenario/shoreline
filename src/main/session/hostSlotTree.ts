import {
    buildPatchDocumentTree,
    parseShoreline,
    type PatchDocumentTree,
} from '@shoreline/lang';

export function parseTree(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}
