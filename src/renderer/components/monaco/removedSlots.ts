import {
    makeFacetId,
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
    lineIndex: LineIndex;
    /** The 1-based line of the caret, if it is in this text. */
    caretLine: number | null;
}

function labelOf(slotId: string): string {
    return slotId.startsWith('stmt:')
        ? 'statement'
        : slotId.slice(slotId.indexOf(':') + 1).replace(/#\d+$/, '');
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
 * How many lines are above the place of `id`, which is right after whatever
 * now comes before the next statement that still plays. While the caret is on
 * a blank line there, the place is below it, so that what is shown never moves
 * the line being typed on. Null while code there does not parse, as that may
 * yet turn out to be the statement.
 */
function placeOf(
    id: string,
    committedIds: readonly string[],
    { caretLine, lineIndex, slots, source }: LiveText,
): number | null {
    const at = committedIds.indexOf(id);
    const indexOf = (ids: readonly string[]) =>
        ids
            .map((other) => slots.findIndex((slot) => slot.id === other))
            .find((index) => index !== -1);
    const next = indexOf(committedIds.slice(at + 1)) ?? slots.length;
    const previous = indexOf(committedIds.slice(0, at).toReversed()) ?? 0;
    if (slots.slice(Math.min(previous, next), next).some((s) => s.broken)) {
        return null;
    }
    const linesAbove = (offset: number) => lineIndex.positionAt(offset).line;
    const above = slots[next - 1];
    const below = slots[next];
    const limit = below
        ? linesAbove(below.span.start)
        : linesAbove(source.length) + 1;
    const place = above
        ? linesAbove(above.span.start + above.sourceText.trimEnd().length) + 1
        : limit;
    return caretLine !== null && caretLine <= limit
        ? Math.max(place, caretLine)
        : place;
}

/** The statements of `committed` that are not in the text, in their order. */
export function removedSlots(
    committed: ReadonlyMap<string, string>,
    text: LiveText,
): RemovedSlot[] {
    const live = new Set(text.slots.map(({ id }) => id));
    const ids = [...committed.keys()];
    return [...committed].flatMap(([slotId, committedText]) => {
        if (live.has(slotId) || slotId.startsWith('type:')) {
            return [];
        }
        const comment = commentOf(committedText, text.source);
        const afterLine = comment ? null : placeOf(slotId, ids, text);
        if (!comment && afterLine === null) {
            return [];
        }
        const offset = comment
            ? 0
            : text.lineIndex.offsetAt(Math.max(0, (afterLine ?? 0) - 1), 0);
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
