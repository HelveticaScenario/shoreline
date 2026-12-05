/**
 * E2E tests for DSL execution flow.
 *
 * Verifies the core workflow: type DSL → execute → audio runs.
 */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';

/** Run `code` in a new buffer and return the run's result. */
async function run(window: Page, code: string) {
    await openUntitledBuffer(window);
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    return window.evaluate(() => window.__TEST_API__!.getLastPatchResult());
}

test.describe('DSL execution', () => {
    test('can set editor value via test API', async ({ window }) => {
        await openUntitledBuffer(window);

        await window.evaluate(() => {
            window.__TEST_API__!.setEditorValue('// test code');
        });

        const value = await window.evaluate(() => {
            return window.__TEST_API__!.getEditorValue();
        });
        expect(value).toBe('// test code');
    });

    test('a sine patch runs and applies its oscillator', async ({ window }) => {
        const result = await run(window, 'out: $sine($hzToV(440))');

        expect(result.success).toBe(true);
        expect(
            result.appliedPatch.modules.map(
                (m: { moduleType: string }) => m.moduleType,
            ),
        ).toContain('$sine');
    });

    test('a scoped sine fills its scope with the full swing', async ({
        window,
    }) => {
        const result = await run(window, 'out: $sine($hzToV(440)).scope()');
        expect(result.success).toBe(true);

        // A sine swings ±5 V.
        await expect
            .poll(() =>
                window.evaluate(async () => {
                    const scopes = await window.__TEST_API__!.getScopeData();
                    return Math.max(
                        0,
                        ...scopes.map(
                            ([, , stats]: [unknown, unknown, any]) =>
                                stats.peakToPeak,
                        ),
                    );
                }),
            )
            .toBeCloseTo(10, 0);
    });

    test('audio health reports the load of a running patch', async ({
        window,
    }) => {
        const result = await run(window, 'out: $sine($hzToV(440))');
        expect(result.success).toBe(true);

        await expect
            .poll(() =>
                window.evaluate(async () => {
                    const health = await window.__TEST_API__!.getAudioHealth();
                    return health.avgUsage;
                }),
            )
            .toBeGreaterThan(0);
    });
});
