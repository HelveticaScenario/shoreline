/**
 * E2E tests for a patch's history: runs and saves become rows, a row previews
 * against the buffer, and restoring one branches from it.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';

const FIRST = "// opening\nbass: $saw('c2').scope();\n";
const SECOND = "// opening\nbass: $saw('c3').scope();\nlead: $sine('c5');\n";
const UNPLAYED = "// a sketch\npad: $sine('e4');\n";

async function setBuffer(window: Page, code: string): Promise<void> {
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
}

async function bufferText(window: Page): Promise<string> {
    return window.evaluate(() => window.__TEST_API__!.getEditorValue());
}

async function run(window: Page): Promise<void> {
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    expect(
        await window.evaluate(
            () => window.__TEST_API__!.getLastPatchResult()?.errors ?? [],
        ),
    ).toEqual([]);
}

async function save(window: Page): Promise<void> {
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+s');
}

/** Answers the save dialog with the name it suggests. */
async function acceptSaveDialogs(electronApp: ElectronApplication) {
    await electronApp.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('modular:fs:show-save-dialog');
        ipcMain.handle(
            'modular:fs:show-save-dialog',
            (_event, defaultPath: string) => defaultPath,
        );
    });
}

async function workspaceRoot(window: Page): Promise<string> {
    return window.evaluate(
        async () => (await window.electronAPI.filesystem.getWorkspace())!.path,
    );
}

interface HistoryLine {
    id: string;
    prev?: string | null;
    src?: string;
    t: string;
}

/** The records in the only history file of the workspace at `root`. */
function historyLines(root: string): HistoryLine[] {
    const dir = path.join(root, '.shoreline', 'history');
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'));
    expect(files).toHaveLength(1);
    return fs
        .readFileSync(path.join(dir, files[0]), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as HistoryLine);
}

const historyTexts = (root: string): string[] =>
    historyLines(root).flatMap(({ src }) => src ?? []);

/** The text of the update that the one of `src` follows. */
function parentText(root: string, src: string): string | undefined {
    const updates = historyLines(root).filter(({ t }) => t === 'u');
    const { prev } = updates.find((u) => u.src === src)!;
    return updates.find(({ id }) => id === prev)?.src;
}

/**
 * Keeps native menus off the screen: `choose` clicks an item of the one last
 * opened, by its label.
 */
async function nativeMenus(electronApp: ElectronApplication) {
    await electronApp.evaluate(({ Menu }) => {
        Menu.prototype.popup = function (this: Electron.Menu) {
            (globalThis as { lastMenu?: Electron.Menu }).lastMenu = this;
        };
    });
    return {
        choose: (label: string) =>
            expect
                .poll(() =>
                    electronApp.evaluate((_electron, wanted) => {
                        const held = globalThis as { lastMenu?: Electron.Menu };
                        const item = held.lastMenu?.items.find(
                            (i) => i.label === wanted,
                        );
                        item?.click();
                        return item !== undefined;
                    }, label),
                )
                .toBe(true),
    };
}

test('a patch keeps what played and what was saved, and goes back to it', async ({
    electronApp,
    window,
}, testInfo) => {
    await acceptSaveDialogs(electronApp);
    const menus = await nativeMenus(electronApp);
    const root = await workspaceRoot(window);
    const rows = window.locator('.history-row');
    const tab = (name: string) => window.getByRole('tab', { name });

    await openUntitledBuffer(window);
    await window.getByRole('button', { name: 'History' }).click();
    await expect(window.locator('.history-panel')).toContainText(
        'History starts when this buffer is first saved.',
    );

    await setBuffer(window, FIRST);
    await save(window);
    await expect
        .poll(() => fs.existsSync(path.join(root, 'untitled.sl')))
        .toBe(true);
    await expect(rows).toHaveCount(1);

    await tab('All Updates').click();
    await run(window);
    await expect(rows).toHaveCount(1);
    await setBuffer(window, SECOND);
    await run(window);
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('+lead');
    await expect(rows.first()).toHaveAttribute('data-sounding', 'true');

    // The same code again changes nothing that plays.
    await run(window);
    await expect(rows).toHaveCount(2);

    // Tag the first run.
    await rows.nth(1).getByLabel('Star or label').click();
    await menus.choose('Add label…');
    await expect(window.getByLabel('Label', { exact: true })).toBeFocused();
    await window.keyboard.type('intro');
    await window.keyboard.press('Enter');
    await tab('Tagged').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('intro');
    await tab('All Updates').click();

    // Preview it, and go back.
    await setBuffer(window, UNPLAYED);
    await rows.nth(1).click();
    const preview = window.getByLabel('History preview');
    await expect(preview).toContainText('// opening');
    await expect(preview.locator('.history-preview-added')).not.toHaveCount(0);
    await window.screenshot({ path: testInfo.outputPath('preview.png') });
    await window.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    expect(await bufferText(window)).toBe(UNPLAYED);

    // Restore it: the sketch is kept, and one undo brings it back.
    await rows.nth(1).click();
    await preview.getByRole('button', { name: 'Restore' }).click();
    await expect(preview).toHaveCount(0);
    await expect.poll(() => bufferText(window)).toBe(FIRST);
    await tab('Saves').click();
    await expect(window.locator('.history-row[data-kind="stash"]')).toHaveCount(
        1,
    );
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => bufferText(window)).toBe(UNPLAYED);
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => bufferText(window)).toBe(FIRST);

    // The next run branches from the restored moment.
    const branched = FIRST.replace('c2', 'g2');
    await setBuffer(window, branched);
    await run(window);
    await tab('All Updates').click();
    await expect(rows).toHaveCount(3);
    await expect.poll(() => historyTexts(root)).toContain(branched);
    expect(parentText(root, branched)).toBe(FIRST);
    await window.screenshot({ path: testInfo.outputPath('branches.png') });

    expect(historyTexts(root)).toContain(SECOND);
});

test('a run just before the window closes is kept', async ({
    electronApp,
    window,
}) => {
    await acceptSaveDialogs(electronApp);
    const root = await workspaceRoot(window);
    await openUntitledBuffer(window);
    await setBuffer(window, FIRST);
    await save(window);
    await expect
        .poll(() => fs.existsSync(path.join(root, 'untitled.sl')))
        .toBe(true);
    await setBuffer(window, SECOND);
    await run(window);
    await expect
        .poll(() =>
            window.evaluate(async () => {
                const { lastAppliedUpdateId } =
                    await window.electronAPI.synthesizer.getTransportState();
                const { updateId } = window.__TEST_API__!.getLastPatchResult()!;
                return lastAppliedUpdateId >= updateId!;
            }),
        )
        .toBe(true);

    const closed = electronApp.waitForEvent('close');
    await electronApp.evaluate(({ BrowserWindow }) => {
        setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    });
    await closed;
    expect(historyTexts(root)).toContain(SECOND);
});

test('looking changes nothing, and an undone restore leaves no branch', async ({
    electronApp,
    window,
}) => {
    const root = await workspaceRoot(window);
    const rows = window.locator('.history-row');
    const preview = window.getByLabel('History preview');
    fs.writeFileSync(path.join(root, 'song.sl'), FIRST);
    await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.send(
            'modular:fs:tree-on-change',
        ),
    );
    await window.getByText('song.sl').first().click();
    await expect.poll(() => bufferText(window)).toBe(FIRST);
    await window.getByRole('button', { name: 'History' }).click();
    await expect(window.locator('.history-panel')).toContainText(
        'No history yet.',
    );
    expect(fs.existsSync(path.join(root, '.shoreline'))).toBe(false);

    // A save made before its text plays is marked once it does.
    const slider = "const cut = $slider('cut', 1, 0, 5);\n";
    const second = `${slider}${SECOND}`;
    await setBuffer(window, second);
    await save(window);
    await expect(rows).toHaveCount(1);
    await run(window);
    await expect(rows.first()).toHaveAttribute('data-sounding', 'true');

    // Jumping to a control's code uncovers the buffer.
    await rows.first().click();
    await expect(preview).toBeVisible();
    await window.getByRole('button', { name: 'Control' }).click();
    await window
        .getByText('cut', { exact: true })
        .last()
        .click({ modifiers: ['ControlOrMeta'] });
    await expect(preview).toHaveCount(0);

    await window.getByRole('button', { name: 'History' }).click();
    await window.getByRole('tab', { name: 'All Updates' }).click();
    await rows.last().click();
    await preview.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => bufferText(window)).toBe(FIRST);
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => bufferText(window)).toBe(second);
    const next = second.replace('c3', 'g3');
    await setBuffer(window, next);
    await run(window);
    await expect.poll(() => historyTexts(root)).toContain(next);
    expect(parentText(root, next)).toBe(second);
});
