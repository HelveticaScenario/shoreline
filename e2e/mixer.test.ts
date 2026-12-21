/** The mixer's hold on the code of the patch it plays. */

import { test, expect, openUntitledBuffer, runInNewBuffer } from './fixtures';

const PLAYING = 'lead: $sine(`c4`)\n';
const OTHER = 'lead: $tri(`c5`)\n';

test('a mute edits the playing buffer while the editor shows another', async ({
    window,
}) => {
    const textOf = (uri: string) =>
        window.evaluate(
            (u) =>
                window.monaco.editor
                    .getModels()
                    .find((m) => m.uri.toString() === u)
                    ?.getValue(),
            uri,
        );
    const activeUri = () =>
        window.evaluate(() => window.__TEST_API__!.getActiveModelUri()!);

    expect((await runInNewBuffer(window, PLAYING)).success).toBe(true);
    const playing = await activeUri();
    await openUntitledBuffer(window);
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), OTHER);
    const other = await activeUri();

    await window.getByRole('button', { exact: true, name: 'Mixer' }).click();
    await window.getByTitle(/^Mute/).first().click();
    await expect.poll(() => textOf(playing)).toBe(`_${PLAYING}`);
    expect(await textOf(other)).toBe(OTHER);

    // The tab shows the edit, and Undo there takes it back.
    await window
        .getByText(/untitled-1/i)
        .first()
        .click();
    await expect.poll(activeUri).toBe(playing);
    const shown = () =>
        window.evaluate(() => window.__TEST_API__!.getEditorValue());
    expect(await shown()).toBe(`_${PLAYING}`);
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(shown).toBe(PLAYING);
});
