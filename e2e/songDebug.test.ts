/**
 * Stepping through a song script: Hold stands the arrangement still, Step
 * plays the next cue and holds on it, and Run from Cursor lands on the cue
 * on the cursor's line, the lit line of the song pane following each.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures';

const SCENES = {
    a: "bass: $saw('a1')\n",
    b: "bass: $saw('g1')\n",
    c: "bass: $saw('e1')\n",
};
const SONG = `scope('bass');
export async function arrange() {
    await cue('a', { bars: 64 });
    await cue('b', { bars: 64 });
    await cue('c', { bars: 64 });
}
`;

async function workspaceRoot(window: Page): Promise<string> {
    return window.evaluate(
        async () => (await window.electronAPI.filesystem.getWorkspace())!.path,
    );
}

/** Lists `names` as patches in the explorer. */
async function listFiles(electronApp: ElectronApplication, names: string[]) {
    await electronApp.evaluate(({ ipcMain }, files) => {
        ipcMain.removeHandler('modular:fs:list-files');
        ipcMain.handle('modular:fs:list-files', () =>
            files.map((name) => ({
                fileType: 'patch',
                name,
                path: name,
                type: 'file',
            })),
        );
    }, names);
}

/** Runs `text` in the open patch and names the History node it made `scene`. */
async function recordScene(
    window: Page,
    patchPath: string,
    text: string,
    scene: string,
): Promise<void> {
    const before = await window.evaluate(
        async (file) => (await window.electronAPI.history.get(file))?.head,
        patchPath,
    );
    await window.evaluate((t) => window.__TEST_API__!.setEditorValue(t), text);
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    let head: string | null | undefined = null;
    await expect
        .poll(async () => {
            head = await window.evaluate(
                async (file) =>
                    (await window.electronAPI.history.get(file))?.head,
                patchPath,
            );
            return head;
        })
        .not.toBe(before);
    await window.evaluate(
        ({ file, name, node }) =>
            window.electronAPI.history.tag(file, {
                kind: 'scene',
                name,
                node,
                op: 'set',
            }),
        { file: patchPath, name: scene, node: head! },
    );
}

/** The song editor's line the pane lights as sounding, or null for none. */
const litLine = (window: Page) =>
    window.evaluate(() => {
        const song = window.monaco.editor
            .getEditors()
            .find((ed) => ed.getModel()?.uri.path.endsWith('.song.ts'));
        const lit = song
            ?.getModel()
            ?.getAllDecorations()
            .find((d) => d.options.className === 'song-active-line');
        return lit?.range.startLineNumber ?? null;
    });

/** Puts the song editor's cursor on `line` and gives it the focus. */
const putCursor = (window: Page, line: number) =>
    window.evaluate((lineNumber) => {
        const song = window.monaco.editor
            .getEditors()
            .find((ed) => ed.getModel()?.uri.path.endsWith('.song.ts'))!;
        song.setPosition({ column: 1, lineNumber });
        song.focus();
    }, line);

test.describe('song debugger', () => {
    test('Hold, Step and Run from Cursor move the lit line', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceRoot(window);
        const patchPath = path.join(root, 'steps.sl');
        fs.writeFileSync(patchPath, SCENES.a);
        fs.writeFileSync(path.join(root, 'steps.song.ts'), SONG);
        await listFiles(electronApp, ['steps.sl']);
        await window.reload();
        await window.waitForLoadState('networkidle');
        await window.getByText('steps.sl').click();
        await expect
            .poll(() =>
                window.evaluate(() => window.__TEST_API__!.getEditorValue()),
            )
            .toBe(SCENES.a);
        // The buffer already holds `a`, so it is recorded last.
        for (const scene of ['b', 'c', 'a'] as const) {
            await recordScene(window, patchPath, SCENES[scene], scene);
        }

        await window.locator('.song-editor-button').click();
        const pane = window.getByRole('region', { name: 'Song script' });
        await expect(pane.locator('.song-editor .view-lines')).toContainText(
            'arrange',
        );
        await pane.locator('.song-play').click();
        await expect(pane.locator('.song-cue')).toContainText('a', {
            timeout: 15_000,
        });
        await expect.poll(() => litLine(window), { timeout: 15_000 }).toBe(3);

        await pane.locator('.song-hold').click();
        await expect(pane.getByRole('status')).toHaveText('Held', {
            timeout: 15_000,
        });
        await expect(pane.locator('.song-hold')).toHaveText('Resume');
        expect(await litLine(window)).toBe(3);

        await pane.locator('.song-step').click();
        await expect(pane.locator('.song-cue')).toContainText('b', {
            timeout: 15_000,
        });
        await expect.poll(() => litLine(window), { timeout: 15_000 }).toBe(4);
        await expect(pane.getByRole('status')).toHaveText('Held');

        await putCursor(window, 5);
        await window.keyboard.press('Control+F10');
        await expect(pane.locator('.song-cue')).toContainText('c', {
            timeout: 15_000,
        });
        await expect.poll(() => litLine(window), { timeout: 15_000 }).toBe(5);
        await expect(pane.getByRole('status')).toHaveText('Held');

        await pane.locator('.song-hold').click();
        await expect(pane.getByRole('status')).toHaveText('Playing', {
            timeout: 15_000,
        });
        expect(await litLine(window)).toBe(5);
    });
});
