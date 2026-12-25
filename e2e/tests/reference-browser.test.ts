/**
 * E2E tests for the docs' reference browser.
 */

import { dragBy, test, expect } from '../fixtures';

test.describe('reference browser', () => {
    test('the index width survives a reload', async ({ window }) => {
        await window.getByRole('button', { name: 'Docs' }).click();
        const index = window.locator('#docs-reference-index');
        await expect(index).toBeVisible({ timeout: 15_000 });
        const measure = async () =>
            Math.round((await index.boundingBox())!.width);
        const before = await measure();
        await dragBy(
            window,
            window.getByRole('separator', { name: 'Resize modules index' }),
            { x: 32, y: 0 },
        );
        await expect.poll(measure).toBe(before + 32);

        await window.reload();
        await window.waitForLoadState('domcontentloaded');

        await expect(index).toBeVisible({ timeout: 15_000 });
        await expect.poll(measure).toBe(before + 32);
    });
});
