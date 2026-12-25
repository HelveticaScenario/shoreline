import {
    buildPatchDocumentTree,
    parseShoreline,
    type PatchDocumentTree,
    type PatchSlotNode,
} from '@shoreline/lang';

/** A buffer's text and what it parses to. */
export interface ParsedText {
    readonly source: string;
    readonly tree: PatchDocumentTree;
}

export function parseTree(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}

export function isSlotBroken(slot: PatchSlotNode): boolean {
    return Boolean(slot.broken);
}

/** Whether `slot` parses and holds something a run plays. */
export function isSlotValid(
    slot: PatchSlotNode | undefined,
): slot is PatchSlotNode {
    return Boolean(slot && slot.kind !== 'type' && !isSlotBroken(slot));
}
