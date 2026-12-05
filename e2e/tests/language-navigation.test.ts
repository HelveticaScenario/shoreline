/**
 * E2E tests for getting from a name to what it means: hover links, Go to
 * Definition and Implementation, and the docs examples' own menu and peek.
 */

import type { Locator, Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';
import { setPatch, trigger } from '../patchEditor';

const HOVER = '.monaco-hover:not(.hidden)';

function card(window: Page, heading: string): Locator {
    return window.locator('.docs-panel .module-card').filter({
        has: window.locator('h3 code', { hasText: `${heading}(` }),
    });
}

/** Where the caret is, as `line:column`. */
function caret(window: Page): Promise<string> {
    return window.evaluate(() => {
        const { lineNumber, column } = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
            .getPosition()!;
        return `${lineNumber}:${column}`;
    });
}

/** A point on `text` in the patch. */
async function pointOn(
    window: Page,
    text: string,
): Promise<{ x: number; y: number }> {
    const span = window
        .locator('.monaco-editor .view-line span span')
        .filter({ hasText: text })
        .last();
    await expect(span).toBeVisible();
    const box = (await span.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe('from a name to what it means', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
    });

    test("a hover's link opens its docs", async ({ window }) => {
        await setPatch(window, "lead: $sa|w('c3')");
        const hover = window.locator(HOVER).first();
        await expect(async () => {
            await trigger(window, 'editor.action.showHover');
            await expect(hover.locator('a').first()).toBeVisible({
                timeout: 2_500,
            });
        }).toPass({ timeout: 30_000 });
        const link = hover.locator('a[data-href^="command:"]').first();
        await expect(link).toHaveText('$saw');
        await link.click();
        await expect(card(window, '$saw').first()).toBeVisible({
            timeout: 10_000,
        });
    });

    test('F12 on a module opens its docs', async ({ window }) => {
        await setPatch(window, 'kick: $tr909.ki|ck($pulse(1))');
        await expect(async () => {
            await window.keyboard.press('F12');
            await expect(card(window, '$tr909.kick').first()).toBeVisible({
                timeout: 2_500,
            });
        }).toPass({ timeout: 30_000 });
        await expect(window.locator('.peekview-widget')).toHaveCount(0);
    });

    test('Go to Definition and Implementation go to a name in the patch', async ({
        window,
    }) => {
        const patch =
            "lead: $saw('c3')\nfunction twice(x) { return x }\nout: twice(le|ad)";
        for (const action of [
            'editor.action.revealDefinition',
            'editor.action.goToImplementation',
        ]) {
            await setPatch(window, patch);
            await expect(async () => {
                await trigger(window, action);
                await expect
                    .poll(() => caret(window), { timeout: 2_500 })
                    .toBe('1:1');
            }).toPass({ timeout: 30_000 });
        }
    });

    test('Cmd + hover underlines a track and shows its line', async ({
        window,
    }) => {
        await setPatch(window, "lead: $saw('c3')\n\n\nout: lead.lpf('c4')|");
        await expect(async () => {
            const at = await pointOn(window, 'lead');
            await window.mouse.move(at.x, at.y + 60);
            await window.keyboard.down('ControlOrMeta');
            await window.mouse.move(at.x, at.y);
            await expect(
                window.locator('.goto-definition-link').first(),
            ).toHaveText('lead', { timeout: 2_500 });
            await expect(window.locator(HOVER).first()).toContainText(
                "lead: $saw('c3')",
                { timeout: 2_500 },
            );
        }).toPass({ timeout: 30_000 });
        await window.keyboard.up('ControlOrMeta');
    });

    test('Cmd + click opens the docs of a module and peeks at a track', async ({
        window,
    }) => {
        await setPatch(window, "lead: $saw('c3')\n\n\nout: lead.lpf('c4')|");
        const peek = window.locator('.editor-panel .peekview-widget');
        await expect(async () => {
            const at = await pointOn(window, 'lead');
            await window.keyboard.down('ControlOrMeta');
            await window.mouse.click(at.x, at.y);
            await window.keyboard.up('ControlOrMeta');
            await expect(peek).toBeVisible({ timeout: 2_500 });
        }).toPass({ timeout: 30_000 });
        await expect(peek).toContainText("$saw('c3')");
        await window.keyboard.press('Escape');
        await expect(peek).toHaveCount(0);

        const at = await pointOn(window, '$saw');
        await window.keyboard.down('ControlOrMeta');
        await window.mouse.click(at.x, at.y);
        await window.keyboard.up('ControlOrMeta');
        await expect(card(window, '$saw').first()).toBeVisible({
            timeout: 10_000,
        });
        await expect(peek).toHaveCount(0);
    });

    test('peeking a module shows its docs page', async ({ window }) => {
        await setPatch(window, "lead: $sa|w('c3')");
        const peek = window.locator('.peekview-widget');
        await expect(async () => {
            await trigger(window, 'editor.action.peekDefinition');
            await expect(peek).toBeVisible({ timeout: 2_500 });
        }).toPass({ timeout: 30_000 });
        await expect(peek.locator('.preview .view-lines')).toContainText(
            /bright\s+sawtooth/,
            { timeout: 10_000 },
        );
    });

    test("a docs example's menu goes to and peeks at a definition", async ({
        electronApp,
        window,
    }) => {
        // The menu is a native one, which nothing can click.
        await electronApp.evaluate(({ Menu }) => {
            Menu.prototype.popup = function popup() {
                (globalThis as { shownMenu?: unknown }).shownMenu = this;
            };
        });
        const choose = (label: string) =>
            electronApp.evaluate((_electron, wanted) => {
                const { items } = (
                    globalThis as unknown as { shownMenu: Electron.Menu }
                ).shownMenu;
                const item = items.find((i) => i.label === wanted);
                item?.click();
                return items.map((i) => i.label).filter(Boolean);
            }, label);

        await window.getByRole('button', { name: 'Docs' }).click();
        const docs = window.locator('.docs-panel');
        await docs.getByRole('button', { name: 'Guide' }).click();
        const sine = docs
            .locator('.code-example.live .view-line span span')
            .filter({ hasText: /\$sine/ })
            .first();
        await expect(sine).toBeVisible({ timeout: 20_000 });

        // Forced, as the caret a first click leaves lies over the name.
        const openMenu = () => sine.click({ button: 'right', force: true });

        const peek = docs.locator('.peekview-widget');
        await expect(async () => {
            await openMenu();
            expect(await choose('Peek Definition')).toEqual([
                'Go to Definition',
                'Peek Definition',
                'Copy',
            ]);
            await expect(peek).toBeVisible({ timeout: 2_500 });
        }).toPass({ timeout: 30_000 });
        await expect(peek).toContainText('sine', { timeout: 10_000 });
        await window.keyboard.press('Escape');
        await expect(peek).toHaveCount(0);

        await expect(async () => {
            await openMenu();
            await choose('Go to Definition');
            await expect(card(window, '$sine').first()).toBeVisible({
                timeout: 2_500,
            });
        }).toPass({ timeout: 30_000 });
    });
});
