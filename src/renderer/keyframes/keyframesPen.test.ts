import { describe, expect, it } from 'vitest';

import {
    type PenStroke,
    cellAt,
    mergeStroke,
    paint,
    penGrid,
    strokeKeyframes,
} from './keyframesPen';

const stroke = (): PenStroke => ({ cells: new Map(), last: null });

describe('pen strokes', () => {
    it('paints the cell under the pen, on 1/16 with no grid', () => {
        expect(penGrid(0)).toBe(16);
        expect(cellAt(0.3, 4)).toBe(1);
        expect(cellAt(1, 4)).toBe(3);
        expect(cellAt(-0.2, 4)).toBe(0);
    });

    it('fills the cells a fast stroke skips', () => {
        const s = stroke();
        paint(s, 0, 0);
        paint(s, 3, 3);
        expect([...s.cells.entries()].sort(([a], [b]) => a - b)).toEqual([
            [0, 0],
            [1, 1],
            [2, 2],
            [3, 3],
        ]);
    });

    it('draws a cell as a step or a ramp from or to the centre', () => {
        const s = stroke();
        paint(s, 1, 4);
        const at = (mode: 'step' | 'rampUp' | 'rampDown') =>
            strokeKeyframes(s, 4, mode).map((k) => [k.value, k.position]);
        expect(at('step')).toEqual([
            [4, 0.25],
            [4, 0.5],
        ]);
        expect(at('rampUp')).toEqual([
            [0, 0.25],
            [4, 0.5],
        ]);
        expect(at('rampDown')).toEqual([
            [4, 0.25],
            [0, 0.5],
        ]);
    });

    it('replaces what the stroke covers and keeps what leads in and out', () => {
        const drawn = [
            { position: 0.25, value: 4 },
            { position: 0.5, value: 4 },
        ];
        const at = (p: number) => p * 10;
        // Keyframes at 0, 0.25 (two), 0.4 and 1: the first one at the
        // start edge stays, and the end edge gets the old curve's value.
        expect(mergeStroke([0, 0.25, 0.25, 0.4, 1], drawn, at)).toEqual([
            { keep: 0, position: 0 },
            { keep: 1, position: 0.25 },
            ...drawn,
            { position: 0.5, value: 5 },
            { keep: 4, position: 1 },
        ]);
    });

    it('keeps nothing at an edge with nothing beyond it', () => {
        const drawn = [
            { position: 0, value: 4 },
            { position: 1, value: 4 },
        ];
        expect(mergeStroke([0, 1], drawn, () => 0)).toEqual(drawn);
    });
});
