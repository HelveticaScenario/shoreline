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
    /** The model the ranges are in, which changes when their buffer's path
     *  does. */
    readonly model: editor.ITextModel;
    /** The current range of entry `index`, or null when it has none. */
    getRange(index: number): Range | null;
    clear: () => void;
}

/** The last line of entry `index`, or null when it has no range or its text
 *  is gone. */
export function endLineOf(
    ranges: ModelRanges | null | undefined,
    index: number | null,
): number | null {
    const range = index === null ? null : ranges?.getRange(index);
    return range && !range.isEmpty() ? range.endLineNumber : null;
}

interface CarriedRanges extends ModelRanges {
    /** Puts the ranges where they are now in `model`, which holds the same
     *  text, and tracks them there. */
    moveTo(model: editor.ITextModel): void;
}

/** The ranges tracked in each model. */
const rangesByModel = new WeakMap<editor.ITextModel, Set<CarriedRanges>>();

/** One tracked range per entry of `ranges` that is not null. */
export function createModelRanges(
    initialModel: editor.ITextModel,
    ranges: readonly (IRange | null)[],
    stickiness: number = Stickiness.NeverGrows,
): ModelRanges {
    let model = initialModel;
    let ids: (string | null)[] = [];
    const track = (current: readonly (IRange | null)[]) => {
        const placed = model.deltaDecorations(
            [],
            current.flatMap((range) =>
                range ? [{ options: { stickiness }, range }] : [],
            ),
        );
        let next = 0;
        ids = current.map((range) => (range ? placed[next++] : null));
        const tracked = rangesByModel.get(model) ?? new Set();
        rangesByModel.set(model, tracked.add(modelRanges));
    };
    const modelRanges: CarriedRanges = {
        clear() {
            if (!model.isDisposed()) {
                model.deltaDecorations(
                    ids.filter((id) => id !== null),
                    [],
                );
            }
            ids = [];
            rangesByModel.get(model)?.delete(modelRanges);
        },
        getRange(index) {
            const id = ids[index] ?? null;
            return id === null || model.isDisposed()
                ? null
                : model.getDecorationRange(id);
        },
        get model() {
            return model;
        },
        moveTo(nextModel) {
            const current = ids.map((_, i) => modelRanges.getRange(i));
            modelRanges.clear();
            model = nextModel;
            track(current);
        },
    };
    track(ranges);
    return modelRanges;
}

/** Moves every range tracked in `from` to `to`, which holds the same text, in
 *  place of the ranges tracked there. */
export function carryModelRanges(
    from: editor.ITextModel,
    to: editor.ITextModel,
): void {
    for (const replaced of [...(rangesByModel.get(to) ?? [])]) {
        replaced.clear();
    }
    for (const ranges of [...(rangesByModel.get(from) ?? [])]) {
        ranges.moveTo(to);
    }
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
        get model() {
            return ranges.model;
        },
        offsetOf(index) {
            const range = ranges.getRange(index);
            return range && ranges.model.getOffsetAt(range.getStartPosition());
        },
    };
}
