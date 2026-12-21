import {
    isTrackSlotKind,
    LineIndex,
    type PatchDocumentTree,
    type PatchSlotKind,
} from '@shoreline/lang';

export interface SlotFoldingRange {
    /** 1-based start line (what Monaco's `FoldingRangeProvider` expects). */
    start: number;
    /** 1-based end line (inclusive). */
    end: number;
}

function isFoldableKind(kind: PatchSlotKind): boolean {
    return (
        isTrackSlotKind(kind) ||
        kind === 'const' ||
        kind === 'statement' ||
        kind === 'globalSetting' ||
        kind === 'globalCall'
    );
}

/**
 * Returns 1-based folding ranges for every multiline top-level slot so Monaco
 * can fold any track/const to its 1-line header synchronously without waiting
 * on async LSP folding ranges or skipping 2-line closing-bracket tracks.
 */
export function computeSlotFoldingRanges(
    tree: PatchDocumentTree,
): SlotFoldingRange[] {
    const lines = new LineIndex(tree.source);
    const ranges: SlotFoldingRange[] = [];
    for (const slot of tree.slots) {
        if (!isFoldableKind(slot.kind)) {
            continue;
        }
        const startLine = lines.positionAt(slot.span.start).line;
        const endLine = lines.positionAt(slot.span.end).line;
        if (endLine > startLine) {
            ranges.push({ end: endLine + 1, start: startLine + 1 });
        }
    }
    return ranges;
}
