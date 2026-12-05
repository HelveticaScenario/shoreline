/**
 * Smoke E2E test: verify the Electron app launches, renders the main window,
 * and the key UI elements are visible.
 */

import { test, expect, openUntitledBuffer, waitForAppReady } from './fixtures';

test.describe('app launch', () => {
    test('the window is titled Shoreline', async ({ window }) => {
        await expect(window).toHaveTitle('Shoreline');
    });

    test('main UI elements are visible', async ({ window }) => {
        // Header with audio controls
        await expect(window.locator('.audio-controls')).toBeVisible({
            timeout: 15_000,
        });

        // Update Patch button
        await expect(
            window.locator('button:has-text("Update Patch")'),
        ).toBeVisible();

        // Stop button
        await expect(window.locator('button:has-text("Stop")')).toBeVisible();
    });

    test('app renders without critical JS errors', async ({ window }) => {
        const errors: string[] = [];
        window.on('pageerror', (error) => {
            errors.push(error.message);
        });

        // Load the app again with the listener in place, until it is ready
        // and the language server marks an error in a patch.
        await window.reload();
        await waitForAppReady(window);
        await openUntitledBuffer(window);
        await window.evaluate(() =>
            window.__TEST_API__!.setEditorValue(`lead: $saw('c3').nope()`),
        );
        await expect(
            window.locator('.monaco-editor .squiggly-error').first(),
        ).toBeVisible({ timeout: 20_000 });

        // Filter out known benign errors
        const criticalErrors = errors.filter(
            (e) =>
                !e.includes('ResizeObserver loop') &&
                !e.includes('net::ERR_') && // network errors from static serve (e.g. missing vite.svg)
                !e.includes('Failed to load resource'),
        );
        expect(criticalErrors).toEqual([]);
    });
});

test.describe('workspace', () => {
    test('an open workspace shows the editor, not "Open Folder"', async ({
        window,
    }) => {
        await expect(window.locator('.editor-panel')).toBeVisible();
        await expect(
            window.locator('button:has-text("Open Folder")'),
        ).toHaveCount(0);
    });
});
