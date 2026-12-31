import type { Page } from '@playwright/test';
import { expect, openUntitledBuffer, runInNewBuffer, test } from './fixtures';

const PATCH = "$setTempo(90)\nbass: $saw('c2').amp(0.1)\n";

const tempo = (window: Page) =>
    window.getByRole('button', { name: /^Tap tempo/ });
const bpm = async (window: Page) => Number(await tempo(window).textContent());
const code = (window: Page) =>
    window.evaluate(() => window.__TEST_API__!.getEditorValue());
const written = async (window: Page) =>
    Number(/\$setTempo\(([\d.]+)\)/.exec(await code(window))?.[1]);

/** Clicks the tempo `times` times, `beatMs` apart. */
async function tap(window: Page, times: number, beatMs: number): Promise<void> {
    const box = (await tempo(window).boundingBox())!;
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < times; i++) {
        await window.mouse.down();
        await window.mouse.up();
        await window.waitForTimeout(beatMs);
    }
}

test('tapping the tempo changes what plays and the code', async ({
    window,
}) => {
    await runInNewBuffer(window, PATCH);
    await expect.poll(() => bpm(window)).toBe(90);

    await tap(window, 5, 400);

    // Clicks land a little late, so only the neighbourhood of the tempo holds.
    const tapped = await written(window);
    expect(tapped).toBeGreaterThan(110);
    expect(tapped).toBeLessThanOrEqual(151);
    await expect.poll(() => bpm(window)).toBe(tapped);
    expect(await code(window)).toBe(PATCH.replace('90', String(tapped)));
});

test('the shortcut taps the tempo from the editor, typing nothing', async ({
    window,
}) => {
    await runInNewBuffer(window, PATCH);
    await window.locator('.monaco-editor .view-lines').first().click();
    for (let i = 0; i < 5; i++) {
        await window.keyboard.press('Control+Shift+T', { delay: 20 });
        await window.waitForTimeout(400);
    }
    const tapped = await written(window);
    expect(tapped).toBeGreaterThan(110);
    expect(tapped).toBeLessThanOrEqual(151);
    await expect.poll(() => bpm(window)).toBe(tapped);
    expect(await code(window)).toBe(PATCH.replace('90', String(tapped)));
});

test('tapping before anything plays writes the tempo in the code', async ({
    window,
}) => {
    await openUntitledBuffer(window);
    await tap(window, 4, 400);
    const tapped = await written(window);
    expect(tapped).toBeGreaterThan(110);
    await expect.poll(() => bpm(window)).toBe(tapped);
});
