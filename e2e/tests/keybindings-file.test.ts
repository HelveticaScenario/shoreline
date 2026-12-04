/**
 * E2E test for keybindings.json: comments are not errors, completion offers
 * the commands, and a mistake is underlined.
 */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';

/** The messages on keybindings.json. */
function problems(window: Page): Promise<string[]> {
    return window.evaluate(() => {
        const { editor } = window.monaco;
        const model = editor
            .getModels()
            .find((m) => m.uri.path.endsWith('keybindings.json'))!;
        return editor
            .getModelMarkers({ resource: model.uri })
            .map((m) => m.message);
    });
}

/** Fills keybindings.json with `marked`, the caret at its `|`. */
async function setFile(window: Page, marked: string): Promise<void> {
    await window.evaluate((text) => {
        const ed = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.uri.path.endsWith('keybindings.json'))!;
        ed.setValue(text.replace('|', ''));
        ed.setPosition(ed.getModel()!.getPositionAt(text.indexOf('|')));
        ed.focus();
    }, marked);
}

test('keybindings.json takes comments, completes commands and marks mistakes', async ({
    window,
}) => {
    await openUntitledBuffer(window);
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+Shift+P');
    await window.locator('.command-palette-input').fill('openKeybindings');
    await window.keyboard.press('Enter');
    await expect
        .poll(() =>
            window.evaluate(() =>
                window.monaco.editor
                    .getEditors()
                    .some((e) =>
                        e.getModel()?.uri.path.endsWith('keybindings.json'),
                    ),
            ),
        )
        .toBe(true);

    const suggest = window.locator('.suggest-widget.visible');
    // The dev server may reload the page as it first loads the JSON language.
    await expect(async () => {
        await setFile(
            window,
            '// mine\n[\n    { "key": "cmd+k", "command": "|" }, // last\n]\n',
        );
        await window.keyboard.press('Escape');
        await window.evaluate(() =>
            window.monaco.editor
                .getEditors()
                .find((e) =>
                    e.getModel()?.uri.path.endsWith('keybindings.json'),
                )!
                .trigger('e2e', 'editor.action.triggerSuggest', {}),
        );
        await window.keyboard.type('newUntitledF');
        await expect(
            suggest.locator('.label-name', {
                hasText: 'workbench.action.files.newUntitledFile',
            }),
        ).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await suggest
        .locator('.monaco-list-row', {
            hasText: 'workbench.action.files.newUntitledFile',
        })
        .first()
        .click();
    expect(
        await window.evaluate(() =>
            window.monaco.editor
                .getModels()
                .find((m) => m.uri.path.endsWith('keybindings.json'))!
                .getValue(),
        ),
    ).toContain(
        '"command": "workbench.action.files.newUntitledFile" }, // last',
    );
    await expect.poll(() => problems(window), { timeout: 10_000 }).toEqual([]);

    await setFile(window, '|[{ "key": "cmd+k", "command": 3 }]');
    await expect
        .poll(() => problems(window), { timeout: 10_000 })
        .toEqual(['Incorrect type. Expected a command id or null.']);
});
