import { describe, expect, test } from 'vitest';
import { type GrooveTemplate, straightTimeOf } from './grooveTiming';

describe('straightTimeOf', () => {
    test('a straight groove leaves every position where it is', () => {
        const straight: GrooveTemplate = { timing: [0] };
        for (const at of [0, 0.3, 5.0625, 99.9]) {
            expect(straightTimeOf(straight, at)).toBeCloseTo(at, 12);
        }
    });

    test("undoes the engine's warp, random offsets included", () => {
        const template: GrooveTemplate = {
            amount: 0.9,
            grid: 8,
            random: 0.2,
            seed: 7,
            timing: [0, 0.3, -0.1],
        };
        // [straight, grooved] pairs from the engine's `GrooveTemplate::warp`.
        const warped = [
            [0, 0.01844708730303748],
            [0.05, 0.05604853044300985],
            [0.1875, 0.18806450905804994],
            [0.4, 0.39523990394953534],
            [1.3, 1.27588885144874231],
            [7.77, 7.77812509470077984],
            [123.456, 123.43455616089526927],
            [1000.01, 1000.00545853583810185],
        ];
        for (const [straight, grooved] of warped) {
            expect(straightTimeOf(template, grooved)).toBeCloseTo(straight, 9);
        }
    });

    test('a swung off-beat starts late', () => {
        const swing: GrooveTemplate = { grid: 16, timing: [0, 0.4] };
        expect(straightTimeOf(swing, 1 / 16)).toBeCloseTo(1.4 / 16, 12);
    });
});
