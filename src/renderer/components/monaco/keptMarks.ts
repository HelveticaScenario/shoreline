import type {
    DirtySlotFacet,
    PatchSlotNode,
    SourceSpan,
} from '@shoreline/lang';

/** Where a statement is in the text. */
export interface PlacedStatement {
    /** Its code when it last parsed. */
    code: string;
    span: SourceSpan;
}

/** Where a facet of a statement in the text is marked. */
export interface PlacedMark extends Pick<
    DirtySlotFacet,
    'facetId' | 'slotId' | 'span'
> {
    statement: PlacedStatement;
}

/**
 * `slots` with each that does not parse as the statements it last was, which
 * the marks in it tell, and the marks of each of those. One without marks stays
 * as it is.
 */
export function lastParsed(
    slots: readonly PatchSlotNode[],
    marks: readonly PlacedMark[],
): {
    kept: ReadonlyMap<PatchSlotNode, readonly PlacedMark[]>;
    slots: PatchSlotNode[];
} {
    const kept = new Map<PatchSlotNode, readonly PlacedMark[]>();
    const read = slots.flatMap((slot) => {
        const inside = marks.filter(
            ({ span, statement }) =>
                slot.broken &&
                slot.span.start <= statement.span.start &&
                span.end <= slot.span.end,
        );
        if (inside.length === 0) {
            return [slot];
        }
        const statements = Map.groupBy(inside, ({ slotId }) => slotId);
        return Array.from(statements, ([id, its]) => {
            const { code } = its[0].statement;
            const statement = { ...slot, id, sourceText: code };
            kept.set(statement, its);
            return statement;
        });
    });
    return { kept, slots: read };
}

/** The `facets` that `marks` show, but for code that is back to what plays. */
export function facetsAt(
    source: string,
    facets: readonly DirtySlotFacet[],
    marks: readonly PlacedMark[],
): { facet: DirtySlotFacet; statement: PlacedStatement }[] {
    return marks.flatMap(({ facetId, span, statement }) => {
        const facet = facets.find((each) => each.facetId === facetId);
        const code = source.slice(span.start, span.end);
        return facet && facet.committedText !== code
            ? [{ facet: { ...facet, span }, statement }]
            : [];
    });
}
