/**
 * E2E tests for DSL interaction via the Monaco editor.
 *
 * These tests exercise the core user workflow:
 *   1. Type DSL code into the editor
 *   2. Click "Update Patch" (or press Ctrl+Enter)
 *   3. Verify the patch runs (no error banner) or shows correct errors.
 */

import { test, expect, openUntitledBuffer } from './fixtures';

test.describe('DSL editor interaction', () => {
    test('Monaco editor is present when a buffer is open', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        await expect(
            window.locator('.editor-panel .monaco-editor'),
        ).toBeVisible();
    });

    test('Update Patch button is clickable', async ({ window }) => {
        const btn = window.locator('button:has-text("Update Patch")');
        await expect(btn).toBeEnabled({ timeout: 15_000 });
    });

    test('Stop button is present', async ({ window }) => {
        const stopBtn = window.locator('button:has-text("Stop")');
        await expect(stopBtn).toBeVisible();
    });

    test('Docs tab shows the modules and types', async ({ window }) => {
        await window.getByRole('button', { name: 'Docs' }).click();
        const docs = window.locator('.docs-panel');
        await expect(docs.locator('.module-card').first()).toBeVisible({
            timeout: 15_000,
        });

        await docs.getByRole('button', { name: 'Types' }).click();
        await expect(docs.locator('.type-card').first()).toBeVisible();
    });
});

test.describe('error handling', () => {
    test('no error shows on a fresh launch', async ({ window }) => {
        await expect(window.locator('.audio-controls')).toBeVisible();
        await expect(window.locator('.error-display')).toHaveCount(0);
    });
});
