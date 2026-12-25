import type { DirtySlotFacet, SourceSpan } from '@shoreline/lang';

/** Where a comment in `source` between `from` and `to` calls `.name`, or -1. */
function mentionOf(
    source: string,
    name: string,
    from: number,
    to: number,
): number {
    const needle = `.${name}`;
    for (
        let at = source.indexOf(needle, from);
        at !== -1 && at + needle.length <= to;
        at = source.indexOf(needle, at + 1)
    ) {
        if (!/[\w$]/.test(source[at + needle.length] ?? '')) {
            return at;
        }
    }
    return -1;
}

/** `span` without the whitespace at its ends; empty at its start if all blank. */
function trimmed(source: string, { end, start }: SourceSpan): SourceSpan {
    const text = source.slice(start, end);
    if (text.trim() === '') {
        return { end: start, start };
    }
    return {
        end: start + text.trimEnd().length,
        start: end - text.trimStart().length,
    };
}

/**
 * The part of the text to mark for each removed facet. Neighbouring removed
 * chain steps all span the same gap, so each commented-out one takes the
 * lines from its own name to the next one's.
 */
export function visibleRemovedSpans(
    source: string,
    facets: readonly DirtySlotFacet[],
): Map<DirtySlotFacet, SourceSpan> {
    const removed = facets.filter((f) => f.kind === 'removed');
    const starts = new Map<DirtySlotFacet, number>();
    const searchFrom = new Map<number, number>();
    for (const facet of removed) {
        const { end, start } = facet.span;
        const from = searchFrom.get(start) ?? start;
        const at = mentionOf(source, facet.label, from, end);
        if (at !== -1) {
            const lineStart = source.lastIndexOf('\n', at) + 1;
            starts.set(facet, Math.max(from, lineStart));
            searchFrom.set(start, at + facet.label.length + 1);
        }
    }
    return new Map(
        removed.map((facet) => {
            const start = starts.get(facet) ?? facet.span.start;
            const next = [...starts.values()].filter(
                (s) => s > start && s < facet.span.end,
            );
            const end = Math.min(facet.span.end, ...next);
            return [facet, trimmed(source, { end, start })];
        }),
    );
}
