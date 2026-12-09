/**
 * Keyboard MIDI mode: the top bar's keyboard button takes the focus off the
 * editor, its keys play instead of typing, and focusing the editor ends it.
 */

import { test, expect, openUntitledBuffer } from './fixtures';
import { patchText } from './patchEditor';

test.describe('keyboard MIDI mode', () => {
    test('the button unfocuses the editor and focusing it again turns the mode off', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        await window.evaluate(() =>
            window.__TEST_API__!.setEditorValue('melody: $saw($midiCV())'),
        );
        const editor = window.locator('.monaco-editor').first();
        const button = window.getByRole('button', {
            name: 'Computer keyboard MIDI',
        });

        await editor.locator('.view-lines').click();
        await expect(editor).toHaveClass(/\bfocused\b/);

        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await expect(editor).not.toHaveClass(/\bfocused\b/);

        // Note keys play instead of typing anywhere.
        await window.keyboard.press('q');
        await window.keyboard.press('z');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        expect(await patchText(window)).toBe('melody: $saw($midiCV())');

        await editor.locator('.view-lines').click();
        await expect(button).toHaveAttribute('aria-pressed', 'false');
        await expect(editor).toHaveClass(/\bfocused\b/);
    });

    test('Escape turns the mode off', async ({ window }) => {
        const button = window.getByRole('button', {
            name: 'Computer keyboard MIDI',
        });
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await window.keyboard.press('Escape');
        await expect(button).toHaveAttribute('aria-pressed', 'false');
    });
});
