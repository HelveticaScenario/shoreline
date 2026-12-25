/**
 * E2E tests for patch editing workflows.
 *
 * Verifies that patches can be modified and re-executed.
 */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';

/** Put `code` in the active buffer, run it and return the run's result. */
async function run(window: Page, code: string) {
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
    expect(
        await window.evaluate(() => window.__TEST_API__!.getEditorValue()),
    ).toBe(code);
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    return window.evaluate(() => window.__TEST_API__!.getLastPatchResult());
}

const moduleTypes = (result: {
    appliedPatch: { modules: { moduleType: string }[] };
}) => result.appliedPatch.modules.map((m) => m.moduleType);

const isClockRunning = (window: Page) =>
    window.evaluate(() => window.__TEST_API__!.isClockRunning());

test.describe('patch editing', () => {
    test('can execute, modify, and re-execute a patch', async ({ window }) => {
        await openUntitledBuffer(window);

        const first = await run(window, 'out: $sine($hzToV(440))');
        expect(first.success).toBe(true);
        expect(moduleTypes(first)).toContain('$sine');

        const second = await run(window, 'out: $saw($hzToV(220))');
        expect(second.success).toBe(true);
        expect(moduleTypes(second)).toContain('$saw');
        expect(moduleTypes(second)).not.toContain('$sine');
    });

    test('stop button stops the clock, and a run starts it again', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        expect((await run(window, 'out: $sine($hzToV(440))')).success).toBe(
            true,
        );
        await expect.poll(() => isClockRunning(window)).toBe(true);

        await window.locator('button:has-text("Stop")').click();
        await expect.poll(() => isClockRunning(window)).toBe(false);

        await window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect.poll(() => isClockRunning(window)).toBe(true);
    });
});
