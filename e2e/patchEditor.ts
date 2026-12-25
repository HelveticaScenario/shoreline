/** Helpers that drive the patch editor as a user does. */

import type { ElectronApplication, Page } from '@playwright/test';
import { expect } from './fixtures';

/** Fills the patch with `marked`, the caret at its `|`. */
export async function setPatch(window: Page, marked: string): Promise<void> {
    const caret = marked.indexOf('|');
    await window.evaluate(
        ({ text, offset }) => {
            const ed = window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
            ed.setValue(text);
            ed.setPosition(ed.getModel()!.getPositionAt(offset));
            ed.focus();
        },
        { offset: caret, text: marked.replace('|', '') },
    );
}

export function patchText(window: Page): Promise<string> {
    return window.evaluate(() =>
        window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
            .getValue(),
    );
}

/**
 * The editor's rendered lines, inlay hints included, with Monaco's
 * non-breaking spaces normalised.
 */
export async function renderedText(window: Page): Promise<string> {
    return window.evaluate(() =>
        [...document.querySelectorAll('.monaco-editor .view-line')]
            .map((line) => ({
                text: (line.textContent ?? '').replace(/ /g, ' '),
                top: (line as HTMLElement).offsetTop,
            }))
            .sort((a, b) => a.top - b.top)
            .map((line) => line.text)
            .join('\n'),
    );
}

/** Runs the editor's action `id`. */
export async function trigger(window: Page, id: string): Promise<void> {
    await window.evaluate((action) => {
        window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
            .trigger('e2e', action, {});
    }, id);
}

/** Starts a run of the patch. The function it returns waits for its errors. */
export async function startRun(window: Page): Promise<() => Promise<string[]>> {
    const before = await window.evaluateHandle(() =>
        window.__TEST_API__!.getLastPatchResult(),
    );
    const ended = () =>
        before.evaluate(
            (last) => window.__TEST_API__!.getLastPatchResult() !== last,
        );
    await window.evaluate(() => void window.__TEST_API__!.executePatch());
    return async () => {
        await expect.poll(ended, { timeout: 20_000 }).toBe(true);
        return window.evaluate(() => {
            const { errorMessage, errors, success } =
                window.__TEST_API__!.getLastPatchResult();
            return success
                ? []
                : [
                      errorMessage,
                      ...(errors ?? []).map(
                          (e: { message: string }) => e.message,
                      ),
                  ].filter(Boolean);
        });
    };
}

/** Runs the patch and returns its errors, none when it ran. */
export async function runPatch(window: Page): Promise<string[]> {
    const errors = await startRun(window);
    return errors();
}

/** The rows of the open action menu, once `title` is among them. */
export async function actionTitles(
    window: Page,
    menu: string,
    title: string,
): Promise<string[]> {
    const rows = window.locator('.action-widget .monaco-list-row');
    await expect(async () => {
        await window.keyboard.press('Escape');
        await trigger(window, menu);
        await expect(rows.filter({ hasText: title }).first()).toBeVisible({
            timeout: 5_000,
        });
    }).toPass({ timeout: 30_000 });
    return rows.allInnerTexts();
}

/** Opens the action menu and picks `title`. */
export async function pickAction(
    window: Page,
    menu: string,
    title: string,
): Promise<void> {
    await actionTitles(window, menu, title);
    await window
        .locator('.action-widget .monaco-list-row')
        .filter({ hasText: title })
        .first()
        // The widget's pointer-block overlay swallows real clicks.
        .dispatchEvent('click');
}

/** The language server's process, or null while there is none. */
export async function languageServerPid(
    app: ElectronApplication,
): Promise<number | null> {
    return app.evaluate(
        ({ app: electron }) =>
            electron
                .getAppMetrics()
                .find(({ name }) => name === 'shoreline-lsp')?.pid ?? null,
    );
}
