/**
 * E2E tests for DSL execution flow.
 *
 * Verifies the core workflow: type DSL → execute → audio runs.
 */

import { test, expect, openUntitledBuffer, runInNewBuffer } from '../fixtures';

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
        const result = await runInNewBuffer(window, 'out: $sine($hzToV(440))');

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
        const result = await runInNewBuffer(
            window,
            'out: $sine($hzToV(440)).scope()',
        );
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
});
