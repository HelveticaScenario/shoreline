import { describe, expect, test } from 'vitest';
import { rulerBars } from './pianorollChrome';

describe('rulerBars', () => {
    test('thins a short period when every bar is narrower than a label', () => {
        // barWidth = 10px -> every = ceil(28 / 10) = 3 bars.
        expect(rulerBars(0, 100, 1, 10)).toEqual([0, 3, 6, 9]);
        // barPeriod = 2, every = 3 -> repeat starts every 4 bars.
        expect(rulerBars(0, 130, 2, 10)).toEqual([0, 4, 8, 12]);
    });

    test('drops a trailing label too close to the next repeat start', () => {
        // barWidth = 8px -> every = ceil(28 / 8) = 4 bars.
        // With period 5, bar 4 would sit 1 bar before bar 5 ("1"), so only repeat starts show.
        expect(rulerBars(0, 96, 5, 8)).toEqual([0, 5, 10]);
        // barWidth = 15px -> every = 2 bars. With period 7, bar 6 is skipped before bar 7.
        expect(rulerBars(0, 165, 7, 15)).toEqual([0, 2, 4, 7, 9]);
    });

    test('keeps the numbered bar the window starts inside', () => {
        expect(rulerBars(6.5, 100, 7, 15)).toEqual([4, 7, 9, 11]);
        expect(rulerBars(5.5, 100, null, 10)).toEqual([3, 6, 9, 12, 15]);
    });

    test('returns empty when right is non-positive or barWidth is non-finite', () => {
        expect(rulerBars(5.5, 0, null, 10)).toEqual([]);
        expect(rulerBars(5.5, -10, 4, 10)).toEqual([]);
        expect(rulerBars(0, 100, 4, Number.NaN)).toEqual([]);
        expect(rulerBars(0, 100, 4, Number.POSITIVE_INFINITY)).toEqual([]);
    });

    test('handles large periods in O(1) per tick and terminates at huge clock positions', () => {
        // period = 1024, barWidth = 0.03125 -> every = 896 < 1024; only repeat starts fit.
        expect(rulerBars(900, 100, 1024, 0.03125)).toEqual([
            0, 1024, 2048, 3072, 4096,
        ]);
        expect(rulerBars(1e18, 100, 4, 10)).toHaveLength(1);
    });
});
