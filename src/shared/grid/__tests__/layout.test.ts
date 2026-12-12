import { describe, expect, test } from 'vitest';

import {
    BUTTONS,
    buttonAt,
    kitPadAt,
    kitPadKey,
    MAX_STEPS,
    notePadAt,
    stepAt,
    stepKey,
    tabAt,
} from '../layout';

describe('the layout', () => {
    test('the steps fill the left half’s top four rows', () => {
        expect(MAX_STEPS).toBe(32);
        expect(stepAt(0, 0)).toBe(0);
        expect(stepAt(7, 0)).toBe(7);
        expect(stepAt(0, 1)).toBe(8);
        expect(stepAt(7, 3)).toBe(31);
        expect(stepAt(8, 0)).toBeNull();
        expect(stepAt(0, 4)).toBeNull();
        for (let i = 0; i < MAX_STEPS; i++) {
            expect(stepAt(...stepKey(i))).toBe(i);
        }
    });

    test('the note pads count rows from the bottom', () => {
        expect(notePadAt(0, 7)).toEqual({ col: 0, row: 0 });
        expect(notePadAt(7, 4)).toEqual({ col: 7, row: 3 });
        expect(notePadAt(8, 7)).toBeNull();
        expect(notePadAt(0, 3)).toBeNull();
    });

    test('the kit pads are 4×4, the first lane at the bottom left', () => {
        expect(kitPadAt(0, 7)).toBe(0);
        expect(kitPadAt(3, 7)).toBe(3);
        expect(kitPadAt(0, 6)).toBe(4);
        expect(kitPadAt(3, 4)).toBe(15);
        expect(kitPadAt(4, 7)).toBeNull();
        for (let lane = 0; lane < 16; lane++) {
            expect(kitPadAt(...kitPadKey(lane))).toBe(lane);
        }
    });

    test('the buttons sit on the right half, clear of the pads', () => {
        for (const [button, [x, y]] of Object.entries(BUTTONS)) {
            expect(x).toBeGreaterThanOrEqual(8);
            expect(buttonAt(x, y)).toBe(button);
        }
        expect(buttonAt(0, 0)).toBeNull();
    });

    test('the tab screen counts from the top left, up to 127', () => {
        expect(tabAt(0, 0)).toBe(0);
        expect(tabAt(0, 1)).toBe(16);
        expect(tabAt(14, 7)).toBe(126);
        expect(tabAt(...BUTTONS.tabs)).toBeNull();
    });
});
