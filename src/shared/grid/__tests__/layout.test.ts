import { describe, expect, test } from 'vitest';

import { gridLayout, keyAt, stepsPerPage } from '../layout';

describe('gridLayout', () => {
    test('fits every row of each size', () => {
        for (const [cols, rows] of [
            [8, 8],
            [16, 8],
        ]) {
            const layout = gridLayout(cols);
            expect([layout.cols, layout.rows]).toEqual([cols, rows]);
            expect(layout.tabRow).toBe(rows - 1);
            expect(layout.controlRow).toBe(rows - 2);
            expect(layout.noteStepRows + layout.keyRows).toBe(
                layout.controlRow,
            );
            expect(layout.barRows).toBe(layout.controlRow);
            expect(layout.kitLanes).toBeLessThanOrEqual(layout.controlRow);
            for (const layer of layout.controls) {
                expect(layer).toHaveLength(cols);
            }
        }
    });

    test('an 8-wide grid keeps a second layer of controls behind shift', () => {
        const { controls } = gridLayout(8);
        expect(controls).toHaveLength(2);
        expect(controls[0].indexOf('shift')).toBe(controls[1].indexOf('shift'));
        const all = new Set(controls.flat().filter((c) => c !== null));
        expect(all).toEqual(
            new Set(gridLayout(16).controls[0].filter((c) => c !== null)),
        );
        expect(all.size).toBe(14);
    });

    test('a 16-wide grid shows every control in one row', () => {
        expect(gridLayout(16).controls).toHaveLength(1);
    });

    test('any other size takes the nearest layout', () => {
        expect(gridLayout(4)).toEqual(gridLayout(8));
        expect(gridLayout(32)).toEqual(gridLayout(16));
    });
});

describe('stepsPerPage', () => {
    test('note mode shows every step row, kit mode one row a lane', () => {
        expect(stepsPerPage(gridLayout(8), false)).toBe(32);
        expect(stepsPerPage(gridLayout(16), false)).toBe(64);
        expect(stepsPerPage(gridLayout(8), true)).toBe(8);
        expect(stepsPerPage(gridLayout(16), true)).toBe(16);
    });
});

describe('keyAt', () => {
    test('a 16-wide keyboard holds two octaves side by side, like a piano', () => {
        const layout = gridLayout(16);
        const whites = [0, 1, 2, 3, 4, 5, 6].map((x) =>
            keyAt(layout, 48, x, 1),
        );
        const blacks = [0, 1, 2, 3, 4, 5, 6, 7].map((x) =>
            keyAt(layout, 48, x, 0),
        );
        expect(whites).toEqual([48, 50, 52, 53, 55, 57, 59]);
        expect(blacks).toEqual([null, 49, 51, null, 54, 56, 58, null]);
        expect(keyAt(layout, 48, 7, 1)).toBeNull();
        expect(keyAt(layout, 48, 8, 1)).toBe(60);
        expect(keyAt(layout, 48, 9, 0)).toBe(61);
        expect(keyAt(layout, 48, 15, 1)).toBeNull();
    });

    test('an 8-wide keyboard holds one octave', () => {
        expect(keyAt(gridLayout(8), 48, 0, 1)).toBe(48);
        expect(keyAt(gridLayout(8), 48, 6, 0)).toBe(58);
        expect(keyAt(gridLayout(8), 48, 8, 1)).toBeNull();
    });
});
