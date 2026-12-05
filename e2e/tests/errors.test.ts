/**
 * E2E tests for error handling.
 *
 * Verifies that invalid DSL produces visible errors.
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

test.describe('error handling', () => {
    test('a syntax error fails the run and shows the error display', async ({
        window,
    }) => {
        const result = await run(window, 'this is not valid javascript {{{');

        expect(result.success).toBe(false);
        await expect(window.locator('.error-display')).toBeVisible();
    });

    test('an unknown module fails the run', async ({ window }) => {
        const result = await run(
            window,
            'out: $nonexistentModule($hzToV(440))',
        );

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('$nonexistentModule');
    });

    test('a thrown error reaches the error message', async ({ window }) => {
        const result = await run(
            window,
            'throw new Error("test error message")',
        );

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('test error message');
    });
});

test.describe('error banner line numbers', () => {
    const runAndReadBanner = async (window: Page, source: string) => {
        await openUntitledBuffer(window);
        await window.evaluate((code) => {
            window.__TEST_API__!.setEditorValue(code);
        }, source);
        await window.evaluate(() => window.__TEST_API__!.executePatch());
        const banner = window.locator('.error-display');
        await expect(banner).toBeVisible({ timeout: 10_000 });
        return banner;
    };

    test('a syntax error shows its line', async ({ window }) => {
        const banner = await runAndReadBanner(
            window,
            'const a = 1;\nconst b = ;\n',
        );
        await expect(banner.locator('.error-message')).toContainText(
            '(line 2)',
        );
    });

    test('an error thrown while the patch runs shows its line', async ({
        window,
    }) => {
        const banner = await runAndReadBanner(
            window,
            'const a = 1;\n\nnotDefined();\n',
        );
        await expect(banner.locator('.error-message')).toContainText(
            'notDefined is not defined (line 3)',
        );
    });

    test('an engine error on one of several same-type modules shows its line', async ({
        window,
    }) => {
        const banner = await runAndReadBanner(
            window,
            'a: $sine("c4");\nb: $sine({ type: "cable", module: "ghost", port: "output" });\n',
        );
        await expect(banner.locator('.validation-error')).toContainText(
            "Module 'ghost' not found for cable source",
        );
        await expect(banner.locator('.error-location')).toHaveText('at line 2');
    });
});
