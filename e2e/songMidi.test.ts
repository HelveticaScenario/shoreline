/**
 * A song script's MIDI bindings: a key played in keyboard MIDI mode reaches
 * the song's `midi.note(...).onPress` handler, whose `queue` launches a
 * History scene at the next bar, and the song pane shows it playing.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures';

const INTRO = "bass: $saw('a1')\n";
const DROP = "bass: $saw('g1')\n";
/** `z` plays C3, note 48, in keyboard MIDI mode's lowest octave. */
const SONG = `scope('bass');
midi.note('c3').onPress(() => queue('drop', { on: 'nextBar' }));
export async function arrange() {
    await cue('intro', { bars: 64 });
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

test.describe('song MIDI bindings', () => {
    test('a key in keyboard MIDI mode launches the scene its handler queues', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceRoot(window);
        const patchPath = path.join(root, 'pads.sl');
        fs.writeFileSync(patchPath, INTRO);
        fs.writeFileSync(path.join(root, 'pads.song.ts'), SONG);
        await listFiles(electronApp, ['pads.sl']);
        await window.reload();
        await window.waitForLoadState('networkidle');
        await window.getByText('pads.sl').click();
        await expect
            .poll(() =>
                window.evaluate(() => window.__TEST_API__!.getEditorValue()),
            )
            .toBe(INTRO);

        await recordScene(window, patchPath, DROP, 'drop');
        await recordScene(window, patchPath, INTRO, 'intro');

        await window.locator('.song-editor-button').click();
        const pane = window.getByRole('region', { name: 'Song script' });
        await expect(pane.locator('.song-editor .view-lines')).toContainText(
            'arrange',
        );
        await pane.locator('.song-play').click();
        await expect(pane.getByRole('status')).toHaveText('Playing', {
            timeout: 15_000,
        });
        await expect(pane.locator('.song-cue')).toContainText('intro', {
            timeout: 15_000,
        });

        await window
            .getByRole('button', { name: 'Computer keyboard MIDI' })
            .click();
        await window.keyboard.press('z');
        await expect(pane.locator('.song-cue')).toContainText('drop', {
            timeout: 15_000,
        });
        await expect(pane.getByRole('status')).toHaveText('Playing');
    });
});
