import { describe, expect, test } from 'vitest';

import type { GridStep } from '../model';
import { barValueIndex, PARAM_PAGE_ORDER, PARAM_PAGES } from '../params';

const step = (
    marks: Partial<{ velocity: number; ratchet: number; chance: number }> = {},
): GridStep => ({
    chance: 1,
    kind: 'played',
    notes: ['c3'],
    ratchet: 1,
    velocity: 5,
    ...marks,
});

describe('PARAM_PAGES', () => {
    test('each page’s values rise and hold its fallback', () => {
        for (const page of PARAM_PAGE_ORDER) {
            const { fallback, values } = PARAM_PAGES[page];
            expect([...values].sort((a, b) => a - b)).toEqual(values);
            expect(values).toContain(fallback);
        }
    });

    test('every page has a bar height for each value within six rows', () => {
        for (const page of PARAM_PAGE_ORDER) {
            expect(PARAM_PAGES[page].values.length).toBeLessThanOrEqual(6);
        }
    });
});

describe('barValueIndex', () => {
    test('a step at its default shows the bar of its default', () => {
        expect(barValueIndex('velocity', step(), 0)).toBe(5);
        expect(barValueIndex('ratchet', step(), 0)).toBe(0);
        expect(barValueIndex('chance', step(), 0)).toBe(5);
        expect(barValueIndex('loops', step(), 0)).toBe(0);
    });

    test('shows the bar nearest a step’s setting', () => {
        expect(barValueIndex('velocity', step({ velocity: 2 }), 0)).toBe(1);
        expect(barValueIndex('velocity', step({ velocity: 2.1 }), 0)).toBe(1);
        expect(barValueIndex('ratchet', step({ ratchet: 3 }), 0)).toBe(2);
        expect(barValueIndex('chance', step({ chance: 0.5 }), 0)).toBe(2);
    });

    test('a step with no bar shows none', () => {
        for (const page of PARAM_PAGE_ORDER) {
            expect(barValueIndex(page, { kind: 'rest' }, 0)).toBeNull();
            expect(barValueIndex(page, { kind: 'tie' }, 0)).toBeNull();
            expect(barValueIndex(page, { kind: 'other' }, 0)).toBeNull();
        }
    });

    test('a <…> step shows the loop the lens shows, and its loops count', () => {
        const loop: GridStep = {
            kind: 'loop',
            loops: [step({ ratchet: 2 }), { kind: 'rest' }, step()],
        };
        expect(barValueIndex('ratchet', loop, 0)).toBe(1);
        expect(barValueIndex('ratchet', loop, 1)).toBeNull();
        expect(barValueIndex('ratchet', loop, 5)).toBe(0);
        expect(barValueIndex('loops', loop, 1)).toBe(2);
    });
});
