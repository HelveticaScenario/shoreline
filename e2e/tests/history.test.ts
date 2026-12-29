/**
 * E2E tests for a patch's history: runs become rows, saving stars what plays,
 * a row previews against the buffer, and restoring one branches from it.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, dragBy, openUntitledBuffer } from '../fixtures';

const FIRST = "// opening\nbass: $saw('c2').scope();\n";
const SECOND = "// opening\nbass: $saw('c3').scope();\nlead: $sine('c5');\n";
const UNPLAYED = "// a sketch\npad: $sine('e4');\n";

async function setBuffer(window: Page, code: string): Promise<void> {
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
}

async function bufferText(window: Page): Promise<string> {
    return window.evaluate(() => window.__TEST_API__!.getEditorValue());
}

/**
 * Plays the buffer and waits until it is heard. The history has only what was,
 * and an output that stops responding takes seconds to be opened again.
 */
async function run(window: Page): Promise<void> {
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    expect(
        await window.evaluate(
            () => window.__TEST_API__!.getLastPatchResult()?.errors ?? [],
        ),
    ).toEqual([]);
    await expect
        .poll(
            () =>
                window.evaluate(async () => {
                    const { lastAppliedUpdateId } =
                        await window.electronAPI.synthesizer.getTransportState();
                    const { updateId } =
                        window.__TEST_API__!.getLastPatchResult()!;
                    return lastAppliedUpdateId >= updateId!;
                }),
            { timeout: 20_000 },
        )
        .toBe(true);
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

test('a patch keeps what played, stars what is saved, and goes back to it', async ({
    electronApp,
    window,
}, testInfo) => {
    await acceptSaveDialogs(electronApp);
    const menus = await nativeMenus(electronApp);
    const root = await workspaceRoot(window);
    const rows = window.locator('.history-row');
    const tab = (name: string) => window.getByRole('tab', { name });
    const notice = window.locator('.star-notice');

    await openUntitledBuffer(window);
    await window.getByRole('button', { name: 'History' }).click();
    await expect(window.locator('.history-panel')).toContainText(
        'No history yet.',
    );

    // An untitled buffer's history shows before it has a file.
    await setBuffer(window, FIRST);
    await run(window);
    await expect(rows).toHaveCount(1);
    expect(fs.existsSync(path.join(root, '.shoreline'))).toBe(false);
    await save(window);
    await expect
        .poll(() => fs.existsSync(path.join(root, 'untitled.sl')))
        .toBe(true);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-starred', 'true');
    await expect(notice).toHaveCount(0);
    expect(fs.readFileSync(path.join(root, 'untitled.sl'), 'utf8')).toMatch(
        /^\/\*\*\n \* @shoreline\n \* @version .*\n \* @id [\w-]+\n/,
    );

    await setBuffer(window, SECOND);
    await run(window);
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('+lead');
    await expect(rows.first()).toHaveAttribute('data-sounding', 'true');

    // The same code again changes nothing that plays.
    await run(window);
    await expect(rows).toHaveCount(2);

    // Saving newer edits stars the last update and says so.
    await setBuffer(window, UNPLAYED);
    await save(window);
    await expect(notice).toContainText('newer edits');
    await expect(rows.first()).toHaveAttribute('data-starred', 'true');
    await expect(rows).toHaveCount(2);

    // Label the first run.
    await rows.nth(1).getByLabel('Star or label').click();
    await menus.choose('Add label…');
    await expect(window.getByLabel('Label', { exact: true })).toBeFocused();
    await window.keyboard.type('intro');
    await window.keyboard.press('Enter');
    await tab('Starred').click();
    await expect(rows).toHaveCount(2);
    await window.getByRole('checkbox', { name: 'Labelled only' }).check();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('intro');
    await window.screenshot({ path: testInfo.outputPath('labelled.png') });
    await tab('All').click();

    // Preview it, and go back.
    await rows.nth(1).click();
    const preview = window.getByLabel('History preview');
    await expect(preview).toContainText('// opening');
    await expect(preview.locator('.cdr.shoreline-dirty-span')).not.toHaveCount(
        0,
    );
    await window.screenshot({ path: testInfo.outputPath('preview.png') });
    await window.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    expect(await bufferText(window)).toBe(UNPLAYED);

    // Restore it, which asks first, as the sketch never played; one undo brings the sketch back.
    await rows.nth(1).click();
    const restore = preview.getByRole('button', { name: 'Restore' });
    window.once('dialog', (dialog) => dialog.dismiss());
    await restore.click();
    await expect(restore).toBeEnabled();
    expect(await bufferText(window)).toBe(UNPLAYED);
    window.once('dialog', (dialog) => dialog.accept());
    await restore.click();
    await expect(preview).toHaveCount(0);
    await expect.poll(() => bufferText(window)).toBe(FIRST);
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => bufferText(window)).toBe(UNPLAYED);
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => bufferText(window)).toBe(FIRST);

    // The next run branches from the restored moment.
    const branched = FIRST.replace('c2', 'g2');
    await setBuffer(window, branched);
    await run(window);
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
    // The run is of the file once the window knows the buffer was saved.
    await expect(window.locator('.buffer-item.active')).toContainText(
        'untitled.sl',
    );
    await setBuffer(window, SECOND);
    await run(window);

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

    const slider = "const cut = $slider('cut', 1, 0, 5);\n";
    const second = `${slider}${SECOND}`;
    await run(window);
    await setBuffer(window, second);
    await run(window);
    await expect(rows).toHaveCount(2);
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

/** The history of the patch at `file`, as the app gives it to its window. */
const historyRows = (window: Page, file: string) =>
    window.evaluate(
        async (at) => (await window.electronAPI.history.get(at))?.rows ?? null,
        file,
    );

test('a slider, a rename, Stop and closing a buffer reach the history', async ({
    electronApp,
    window,
}) => {
    const root = await workspaceRoot(window);
    const file = path.join(root, 'song.sl');
    fs.writeFileSync(file, `const cut = $slider('cut', 1, 0, 5);\n${FIRST}`);
    await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.send(
            'modular:fs:tree-on-change',
        ),
    );
    await window.getByText('song.sl').first().click();
    await expect.poll(() => bufferText(window)).toContain('$slider');
    await run(window);
    await expect
        .poll(async () => (await historyRows(window, file))?.length)
        .toBe(1);

    // One drag moves the slider many times and makes one point.
    await window.getByRole('button', { name: 'Control' }).click();
    await dragBy(window, window.locator('input[type="range"]').first(), {
        x: 40,
        y: 0,
    });
    await expect
        .poll(async () =>
            (await historyRows(window, file))?.map((r) => r.control ?? false),
        )
        .toEqual([false, true]);

    await window.getByRole('button', { name: 'History' }).click();
    const sounding = window.locator('.history-row[data-sounding]');
    await expect(sounding).toHaveCount(1);
    await window.getByRole('button', { name: /Stop/ }).click();
    await expect(sounding).toHaveCount(0);

    // Its file holds no history ID yet, so only the rename itself ties them.
    expect(fs.readFileSync(file, 'utf8')).not.toContain('@id');
    await window.evaluate(() =>
        window.electronAPI.filesystem.renameFile('song.sl', 'tune.sl'),
    );
    expect(await historyRows(window, path.join(root, 'tune.sl'))).toHaveLength(
        2,
    );

    await electronApp.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('ui:show-unsaved-changes-dialog');
        ipcMain.handle('ui:show-unsaved-changes-dialog', () => 1);
    });
    await openUntitledBuffer(window);
    await setBuffer(window, SECOND);
    await run(window);
    await expect
        .poll(async () => (await historyRows(window, 'untitled-1'))?.length)
        .toBe(1);
    await window.locator('.monaco-editor').first().click();
    await window.keyboard.press('ControlOrMeta+w');
    await expect.poll(() => historyRows(window, 'untitled-1')).toBeNull();
});

test('saving while an update compiles stars it, and so does the command', async ({
    electronApp,
    window,
}) => {
    await acceptSaveDialogs(electronApp);
    const root = await workspaceRoot(window);
    const file = path.join(root, 'untitled.sl');
    const starred = async () =>
        (await historyRows(window, file))?.map((r) => r.starred);
    await openUntitledBuffer(window);
    await setBuffer(window, FIRST);
    await window.locator('.monaco-editor').first().click();
    await window.evaluate(() => {
        void window.__TEST_API__!.executePatch();
    });
    await window.keyboard.press('ControlOrMeta+s');
    await expect.poll(starred).toEqual([true]);

    await setBuffer(window, SECOND);
    await run(window);
    await expect.poll(starred).toEqual([true, false]);
    await window.keyboard.press('ControlOrMeta+Shift+P');
    await window.locator('.command-palette-input').fill('Star Last Update');
    await window.keyboard.press('Enter');
    await expect.poll(starred).toEqual([true, true]);
});

test('a preview opens a few lines above the first change', async ({
    window,
}, testInfo) => {
    const intro = Array.from({ length: 120 }, (_, i) => `// line ${i + 1}\n`);
    await openUntitledBuffer(window);
    await setBuffer(window, `${intro.join('')}${FIRST}`);
    await run(window);
    await setBuffer(
        window,
        `${intro.join('')}${FIRST.replace('c2', 'c3')}${intro.join('')}`,
    );
    await run(window);
    await window.getByRole('button', { name: 'History' }).click();
    const rows = window.locator('.history-row');
    await expect(rows).toHaveCount(2);
    await rows.last().click();
    const lines = window.getByLabel('History preview').locator('.view-line');
    const line = (text: string) => lines.getByText(text, { exact: true });
    await expect(
        window
            .getByLabel('History preview')
            .locator('.cdr.shoreline-dirty-span'),
    ).toBeInViewport();
    // The change is on line 122.
    await expect(line('// line 119')).toBeInViewport();
    await expect(line('// line 118')).not.toBeInViewport();
    await window.screenshot({ path: testInfo.outputPath('scrolled.png') });
});
