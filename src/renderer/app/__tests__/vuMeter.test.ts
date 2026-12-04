import { describe, expect, test } from 'vitest';

import {
    VU_FLOOR_DB,
    isClipping,
    newBallistics,
    updateBallistics,
} from '../vuMeter';

test('only a peak above 0 dB clips', () => {
    expect(isClipping(0)).toBe(false);
    expect(isClipping(0.1)).toBe(true);
});

describe('meter ballistics', () => {
    test('the peak marker holds for 1.5 s, then falls 24 dB a second', () => {
        const meter = newBallistics();
        updateBallistics(meter, -6, 1000);
        const marker = [2000, 2500, 2600, 2700, 2800].map((now) => {
            updateBallistics(meter, VU_FLOOR_DB, now);
            return meter.displayPeakDb;
        });
        [-6, -6, -8.4, -10.8, -13.2].forEach((db, i) =>
            expect(marker[i]).toBeCloseTo(db, 9),
        );
    });

    test('the fast layer falls 96 dB a second, down to the floor', () => {
        const meter = newBallistics();
        updateBallistics(meter, 0, 1000);
        updateBallistics(meter, -100, 1100);
        expect(meter.displayFastDb).toBeCloseTo(-9.6, 9);
        updateBallistics(meter, -100, 2100);
        expect(meter.displayFastDb).toBe(VU_FLOOR_DB);
    });
});
