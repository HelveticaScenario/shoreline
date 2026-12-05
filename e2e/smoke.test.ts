/**
 * Smoke E2E test: verify the Electron app launches, renders the main window,
 * and the key UI elements are visible.
 */

import { test, expect } from './fixtures';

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

        // Load the app again with the listener in place, until it mounts.
        await window.reload();
        await window.waitForFunction(() => window.__TEST_API__ !== undefined);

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
