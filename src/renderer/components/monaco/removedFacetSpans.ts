import type { DirtySlotFacet, SourceSpan } from '@shoreline/lang';

/** The characters of `text` that are neither space nor `//`, with their places. */
const solidOf = (text: string) =>
    [...text.matchAll(/\/\/|(\S)/g)].filter(([, character]) => character);

/** Where `source` in `span` has `code`, whatever space and `//` are in it. */
function commentedOut(
    source: string,
    code: string,
    { end, start }: SourceSpan,
): SourceSpan | null {
    const textOf = (solid: ReturnType<typeof solidOf>) =>
        solid.map(([character]) => character).join('');
    const found = solidOf(source.slice(start, end));
    const wanted = textOf(solidOf(code));
    const at = textOf(found).indexOf(wanted);
    return at === -1
        ? null
        : {
              end: start + found[at + wanted.length - 1].index + 1,
              start: start + found[at].index,
          };
}

/** `span` without the whitespace at its ends. */
function trimmed(source: string, { end, start }: SourceSpan): SourceSpan {
    const text = source.slice(start, end);
    return {
        end: start + text.trimEnd().length,
        start: end - text.trimStart().length,
    };
}

/**
 * The part of the text to mark for each removed facet. Neighbouring removed
 * chain steps all span the same gap, so each commented-out one takes the
 * lines from its own code to the next one's. The place of any other is empty,
 * at the start of its span.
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
        const code =
            facet.committedText &&
            commentedOut(source, facet.committedText, { end, start: from });
        if (code) {
            const lineStart = source.lastIndexOf('\n', code.start) + 1;
            starts.set(facet, Math.max(from, lineStart));
            searchFrom.set(start, code.end);
        }
    }
    return new Map(
        removed.map((facet) => {
            const start = starts.get(facet);
            if (start === undefined) {
                const at = facet.span.start;
                return [facet, { end: at, start: at }];
            }
            const next = [...starts.values()].filter(
                (s) => s > start && s < facet.span.end,
            );
            const end = Math.min(facet.span.end, ...next);
            return [facet, trimmed(source, { end, start })];
        }),
    );
}
