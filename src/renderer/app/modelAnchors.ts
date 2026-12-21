/**
 * Positions in a text model that follow the user's edits. They are model
 * decorations, which outlive the editor showing another model and coming
 * back; an editor's own decoration collection is dropped when its model is
 * detached.
 */
import type { editor, IRange, Range } from 'monaco-editor';

/** Monaco's TrackedRangeStickiness: whether text typed at either edge of a
 *  range is part of it. */
export const Stickiness = {
    AlwaysGrows: 0,
    NeverGrows: 1,
} as const;

/** Ranges in a text model that follow the user's edits. */
export interface ModelRanges {
    /** The current range of entry `index`, or null when it has none. */
    getRange(index: number): Range | null;
    clear: () => void;
}

/** One tracked range per entry of `ranges` that is not null. */
export function createModelRanges(
    model: editor.ITextModel,
    ranges: readonly (IRange | null)[],
    stickiness: number = Stickiness.NeverGrows,
): ModelRanges {
    let ids = model.deltaDecorations(
        [],
        ranges.flatMap((range) =>
            range ? [{ options: { stickiness }, range }] : [],
        ),
    );
    let next = 0;
    const slots = ranges.map((range) => (range ? next++ : null));
    return {
        clear() {
            if (!model.isDisposed()) {
                model.deltaDecorations(ids, []);
            }
            ids = [];
        },
        getRange(index) {
            const slot = slots[index] ?? null;
            const id = slot === null ? undefined : ids[slot];
            return id === undefined || model.isDisposed()
                ? null
                : model.getDecorationRange(id);
        },
    };
}

/** The `length` characters after a 1-based line and column. */
export function rangeOnLine(
    { column, line }: { line: number; column: number },
    length: number,
): IRange {
    return {
        endColumn: column + length,
        endLineNumber: line,
        startColumn: column,
        startLineNumber: line,
    };
}

export interface ModelAnchors {
    readonly model: editor.ITextModel;
    /** The current offset of anchor `index`, or null when it has none. */
    offsetOf(index: number): number | null;
    clear: () => void;
}

/** One anchor per entry of `positions`, at its 1-based line and column. */
export function createModelAnchors(
    model: editor.ITextModel,
    positions: readonly ({ line: number; column: number } | null)[],
): ModelAnchors {
    const ranges = createModelRanges(
        model,
        positions.map((p) => p && rangeOnLine(p, 1)),
    );
    return {
        clear: ranges.clear,
        model,
        offsetOf(index) {
            const range = ranges.getRange(index);
            return range && model.getOffsetAt(range.getStartPosition());
        },
    };
}
