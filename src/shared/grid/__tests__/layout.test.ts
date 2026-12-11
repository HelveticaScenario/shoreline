import { describe, expect, test } from 'vitest';

import { GRID_LAYOUT, keyAt, stepsPerPage } from '../layout';

describe('GRID_LAYOUT', () => {
    test('fits every row of the grid', () => {
        const layout = GRID_LAYOUT;
        expect(layout.tabRow).toBe(layout.rows - 1);
        expect(layout.controlRow).toBe(layout.rows - 2);
        expect(layout.noteStepRows + layout.keyRows).toBe(layout.controlRow);
        expect(layout.barRows).toBe(layout.controlRow);
        expect(layout.kitLanes).toBeLessThanOrEqual(layout.controlRow);
        expect(layout.controls).toHaveLength(layout.cols);
    });
});

describe('stepsPerPage', () => {
    test('note mode shows every step row, kit mode one row a lane', () => {
        expect(stepsPerPage(false)).toBe(64);
        expect(stepsPerPage(true)).toBe(16);
    });
});

describe('keyAt', () => {
    test('the keyboard holds two octaves side by side, like a piano', () => {
        const whites = [0, 1, 2, 3, 4, 5, 6].map((x) => keyAt(48, x, 1));
        const blacks = [0, 1, 2, 3, 4, 5, 6, 7].map((x) => keyAt(48, x, 0));
        expect(whites).toEqual([48, 50, 52, 53, 55, 57, 59]);
        expect(blacks).toEqual([null, 49, 51, null, 54, 56, 58, null]);
        expect(keyAt(48, 7, 1)).toBeNull();
        expect(keyAt(48, 8, 1)).toBe(60);
        expect(keyAt(48, 9, 0)).toBe(61);
        expect(keyAt(48, 15, 1)).toBeNull();
        expect(keyAt(48, 16, 1)).toBeNull();
    });
});
