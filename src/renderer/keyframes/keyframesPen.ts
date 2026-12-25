/**
 * The keyframe editor's pen: a stroke paints grid cells, each with the
 * pen's height, and each painted cell becomes keyframes. A step holds the
 * height across its cell; a ramp runs between the centre (0 V) and the
 * height, rising or falling. Neighbouring cells meet as two keyframes at
 * one position, so the value jumps between them.
 */

import { quantizePosition } from './keyframesModel';

export type PenMode = 'step' | 'rampUp' | 'rampDown';

export const PEN_MODES: { mode: PenMode; label: string }[] = [
    { label: 'step', mode: 'step' },
    { label: 'ramp up', mode: 'rampUp' },
    { label: 'ramp down', mode: 'rampDown' },
];

/** The grid the pen paints on when snapping is off. */
const FALLBACK_GRID = 16;

export function penGrid(grid: number): number {
    return grid > 0 ? grid : FALLBACK_GRID;
}

/** The cell holding position `p` on a grid of `grid` cells. */
export function cellAt(p: number, grid: number): number {
    return Math.min(grid - 1, Math.max(0, Math.floor(p * grid)));
}

/** Cells painted so far, cell index to volts, and the last one painted. */
export interface PenStroke {
    cells: Map<number, number>;
    last: { cell: number; volts: number } | null;
}

/**
 * Paint `cell` at `volts`, and the cells a fast stroke skipped since the
 * last one, their heights spread evenly between.
 */
export function paint(stroke: PenStroke, cell: number, volts: number): void {
    const last = stroke.last;
    if (last && Math.abs(cell - last.cell) > 1) {
        const step = cell > last.cell ? 1 : -1;
        const span = cell - last.cell;
        for (let c = last.cell + step; c !== cell; c += step) {
            const t = (c - last.cell) / span;
            stroke.cells.set(c, last.volts + (volts - last.volts) * t);
        }
    }
    stroke.cells.set(cell, volts);
    stroke.last = { cell, volts };
}

/** A keyframe the pen writes: a value at a position. */
export interface PenKeyframe {
    value: number;
    position: number;
}

/** The keyframes the painted cells draw in `mode`, in order. */
export function strokeKeyframes(
    stroke: PenStroke,
    grid: number,
    mode: PenMode,
): PenKeyframe[] {
    const cells = [...stroke.cells.entries()].sort(([a], [b]) => a - b);
    return cells.flatMap(([cell, volts]) => {
        // Rounded as the code holds positions, so a later stroke finds them.
        const start = quantizePosition(cell / grid);
        const end = quantizePosition((cell + 1) / grid);
        const [from, to] =
            mode === 'step'
                ? [volts, volts]
                : mode === 'rampUp'
                  ? [0, volts]
                  : [volts, 0];
        return [
            { position: start, value: from },
            { position: end, value: to },
        ];
    });
}

/** One keyframe of a list after a stroke: an earlier one kept, or a drawn one. */
export type StrokeEntry =
    { keep: number; position: number } | ({ keep?: undefined } & PenKeyframe);

/**
 * The keyframe list after drawing `drawn` over keyframes at `positions`.
 * Keyframes inside the drawn span go. Where keyframes lie beyond an edge of
 * the span, the keyframe at the edge stays, or one is added there at
 * `valueAt` that position, so the value leading in or out meets the old
 * curve at the edge; a segment that was curved keeps its curve on a shorter
 * span, so its shape changes. Where nothing lies beyond an edge, nothing is
 * kept at it.
 */
export function mergeStroke(
    positions: number[],
    drawn: PenKeyframe[],
    valueAt: (position: number) => number,
): StrokeEntry[] {
    if (drawn.length === 0) {
        return positions.map((position, keep) => ({ keep, position }));
    }
    const start = drawn[0].position;
    const end = drawn[drawn.length - 1].position;
    const indices = [...positions.keys()];
    const kept = (i: number) => ({ keep: i, position: positions[i] });
    const outside = indices.filter((i) => positions[i] < start).map(kept);
    const beyond = indices.filter((i) => positions[i] > end).map(kept);
    const edge = (position: number, at: number): StrokeEntry[] =>
        at >= 0 ? [kept(at)] : [{ position, value: valueAt(position) }];
    return [
        ...outside,
        ...(outside.length > 0 ? edge(start, positions.indexOf(start)) : []),
        ...drawn,
        ...(beyond.length > 0 ? edge(end, positions.lastIndexOf(end)) : []),
        ...beyond,
    ];
}
