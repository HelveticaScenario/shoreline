import {
    makeFacetId,
    slotKeyOf,
    type DirtySlotFacet,
    type LineIndex,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';

/** A statement that plays and is not in the text. */
export interface RemovedSlot {
    /** Its span is empty, or where it is commented out. */
    facet: Omit<DirtySlotFacet, 'facetKey'>;
    /**
     * How many lines are above the place to show it, or null for one that is
     * commented out, which shows itself.
     */
    afterLine: number | null;
}

interface LiveText {
    source: string;
    slots: readonly PatchSlotNode[];
    /** Its statements and those that play, each by the other. */
    pairs: ReadonlyMap<PatchSlotNode, PatchSlotNode>;
    lineIndex: LineIndex;
    /** The 1-based line of the caret, if it is in this text. */
    caretLine: number | null;
    /** The `afterLine` that each statement is shown at, by id. */
    shownAt: ReadonlyMap<string, number>;
}

/** The 1-based lines that the code of a statement in the text is on. */
interface CodeLines {
    first: number;
    last: number;
}

function labelOf(slotId: string): string {
    return slotId.startsWith('stmt:')
        ? 'statement'
        : slotKeyOf(slotId).slice(slotId.indexOf(':') + 1);
}

/** Where every line of `code` is commented out in `source`. */
function commentOf(code: string, source: string): SourceSpan | null {
    const lines = source.split('\n');
    const wanted = code.split('\n').map((line) => `// ${line.trim()}`);
    const isWanted = (line: string | undefined, i: number) =>
        line?.trim().replace(/^\/\/\s*/, '// ') === wanted[i];
    const at = lines.findIndex((_, line) =>
        wanted.every((_code, i) => isWanted(lines[line + i], i)),
    );
    if (at === -1) {
        return null;
    }
    const before = lines.slice(0, at).reduce((n, l) => n + l.length + 1, 0);
    const text = lines.slice(at, at + wanted.length).join('\n');
    return {
        end: before + text.length,
        start: before + text.length - text.trimStart().length,
    };
}

/**
 * How many lines are above the place of statement `at` of those that play,
 * given the lines of each statement of the text. One that is shown stays where
 * it is while that is between the statements it was between, as moving it could
 * move the line being typed on. Any other goes right after whatever comes
 * before the next statement that still plays, but below a caret between the
 * two. While code there does not parse it gets no place, as that code may yet
 * turn out to be the statement.
 */
function placeOf(
    at: number,
    played: readonly PatchSlotNode[],
    code: readonly CodeLines[],
    { caretLine, lineIndex, pairs, shownAt, slots, source }: LiveText,
): number | null {
    const indexOf = (others: readonly PatchSlotNode[]) => {
        const kept = others.find((slot) => pairs.has(slot));
        return kept && slots.indexOf(pairs.get(kept)!);
    };
    const next = indexOf(played.slice(at + 1)) ?? slots.length;
    const previous = indexOf(played.slice(0, at).toReversed()) ?? -1;
    const shown = shownAt.get(played[at].id);
    const around = slots.slice(Math.max(0, Math.min(previous, next)), next);
    if (around.some(({ broken }) => broken)) {
        return shown ?? null;
    }

    const lineAfterText = lineIndex.positionAt(source.length).line + 2;
    if (
        shown !== undefined &&
        (code[previous]?.last ?? 0) <= shown &&
        shown < (code[next]?.first ?? lineAfterText) &&
        !code.some(({ first, last }) => first <= shown && shown < last)
    ) {
        return shown;
    }
    const codeBelow = (line: number) =>
        code.find(({ first }) => first > line)?.first ?? lineAfterText;
    const place = code[next - 1]?.last ?? codeBelow(0) - 1;
    return shown === undefined &&
        caretLine !== null &&
        place < caretLine &&
        caretLine < codeBelow(place)
        ? caretLine
        : place;
}

/** The statements of `played` that are not in the text, in their order. */
export function removedSlots(
    played: readonly PatchSlotNode[],
    text: LiveText,
): RemovedSlot[] {
    const lineOf = (offset: number) =>
        text.lineIndex.positionAt(offset).line + 1;
    const code = text.slots.map(({ span: { end, start } }) => ({
        first: lineOf(start),
        last: lineOf(start + text.source.slice(start, end).trimEnd().length),
    }));
    return played.flatMap((slot, at) => {
        if (text.pairs.has(slot)) {
            return [];
        }
        const { id: slotId, sourceText: committedText } = slot;
        const comment = commentOf(committedText, text.source);
        const afterLine = comment ? null : placeOf(at, played, code, text);
        if (!comment && afterLine === null) {
            return [];
        }
        // At the end of the line above it, to go down with what is typed there.
        const offset = afterLine
            ? text.lineIndex.offsetAt(afterLine - 1, Infinity)
            : 0;
        return {
            afterLine,
            facet: {
                committedSpan: { end: committedText.length, start: 0 },
                committedText,
                facetId: makeFacetId(slotId, 'delete'),
                kind: 'removed' as const,
                label: labelOf(slotId),
                slotId,
                span: comment ?? { end: offset, start: offset },
            },
        };
    });
}
