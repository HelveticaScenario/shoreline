/**
 * E2E tests for the explorer's workspace tree: folders expand on click, a
 * click opens a patch, dragging an entry onto a folder moves it on disk with
 * its open buffer, and an asset dragged into the editor inserts its path.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';

/** Lists the workspace from disk, as the app's own listing does. */
async function listFromDisk(electronApp: ElectronApplication) {
    await electronApp.evaluate(({ ipcMain }) => {
        const nodeFs = process.getBuiltinModule('fs');
        const nodePath = process.getBuiltinModule('path');
        const root = process.env.E2E_WORKSPACE!;
        type Entry = {
            name: string;
            path: string;
            type: 'file' | 'directory';
            fileType?: string;
            children?: Entry[];
        };
        const read = (dir: string, rel: string): Entry[] =>
            nodeFs
                .readdirSync(dir, { withFileTypes: true })
                .flatMap((item): Entry[] => {
                    const itemRel = rel ? `${rel}/${item.name}` : item.name;
                    if (item.isDirectory()) {
                        const children = read(
                            nodePath.join(dir, item.name),
                            itemRel,
                        );
                        return children.length > 0
                            ? [
                                  {
                                      children,
                                      name: item.name,
                                      path: itemRel,
                                      type: 'directory',
                                  },
                              ]
                            : [];
                    }
                    const fileType = item.name.endsWith('.js')
                        ? 'patch'
                        : item.name.endsWith('.wav')
                          ? 'wav'
                          : undefined;
                    return fileType
                        ? [
                              {
                                  fileType,
                                  name: item.name,
                                  path: itemRel,
                                  type: 'file',
                              },
                          ]
                        : [];
                })
                .sort((a, b) =>
                    a.type !== b.type
                        ? a.type === 'directory'
                            ? -1
                            : 1
                        : a.name.localeCompare(b.name),
                );
        ipcMain.removeHandler('modular:fs:list-files');
        ipcMain.handle('modular:fs:list-files', () => read(root, ''));
    });
}

const row = (window: Page, name: string) =>
    window.locator('.workspace-tree .tree-entry', { hasText: name });

const treeNames = (window: Page) =>
    window.locator('.workspace-tree .tree-name').allTextContents();

/**
 * Drags `source` onto the middle of `target` in small steps and releases at
 * once, as a quick hand would.
 */
async function dragOnto(window: Page, source: Locator, target: Locator) {
    const from = (await source.boundingBox())!;
    const to = (await target.boundingBox())!;
    const y = to.y + to.height / 2;
    await window.mouse.move(from.x + 20, from.y + from.height / 2);
    await window.mouse.down();
    await window.mouse.move(from.x + 25, from.y + from.height / 2, {
        steps: 3,
    });
    await window.mouse.move(to.x + 40, y, { steps: 10 });
    await window.mouse.up();
}

async function workspaceDir(electronApp: ElectronApplication) {
    return electronApp.evaluate(() => process.env.E2E_WORKSPACE!);
}

test.describe('workspace tree', () => {
    test.beforeEach(async ({ electronApp, window }) => {
        const root = await workspaceDir(electronApp);
        fs.mkdirSync(path.join(root, 'songs'), { recursive: true });
        fs.mkdirSync(path.join(root, 'samples'), { recursive: true });
        fs.writeFileSync(
            path.join(root, 'songs', 'intro.js'),
            'keys: $sine("c4")\n',
        );
        fs.writeFileSync(path.join(root, 'loose.js'), '// loose\n');
        fs.writeFileSync(path.join(root, 'samples', 'kick.wav'), '');
        await listFromDisk(electronApp);
        await window.getByTitle('Refresh file tree').click();
        await expect(row(window, 'loose.js')).toBeVisible();
    });

    test('a folder expands on click and a patch opens on click', async ({
        window,
    }) => {
        expect(await treeNames(window)).toEqual([
            'samples',
            'songs',
            'loose.js',
        ]);
        await row(window, 'songs').click();
        expect(await treeNames(window)).toEqual([
            'samples',
            'songs',
            'intro.js',
            'loose.js',
        ]);

        await row(window, 'intro.js').click();
        await expect(window.locator('.monaco-editor').first()).toBeVisible();
        await expect(row(window, 'intro.js')).toHaveClass(/\bactive\b/);
    });

    test('dragging an open file onto a folder moves it with its buffer', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        await row(window, 'loose.js').dblclick();
        await expect(window.locator('.monaco-editor').first()).toBeVisible();

        await dragOnto(window, row(window, 'loose.js'), row(window, 'songs'));

        await expect
            .poll(() => fs.existsSync(path.join(root, 'songs', 'loose.js')))
            .toBe(true);
        expect(fs.existsSync(path.join(root, 'loose.js'))).toBe(false);
        await expect(row(window, 'loose.js')).toHaveClass(/\bactive\b/);
        await expect(
            window.locator('.file-list li', { hasText: 'loose.js' }),
        ).toHaveCount(1);
    });

    test('a moved file keeps its undo history', async ({ window }) => {
        await row(window, 'loose.js').dblclick();
        await window.locator('.monaco-editor .view-lines').first().click();
        await window.keyboard.type('x');
        const text = () =>
            window.evaluate(() => window.__TEST_API__!.getEditorValue());
        await expect.poll(text).toContain('x');

        await dragOnto(window, row(window, 'loose.js'), row(window, 'songs'));
        await expect(row(window, 'loose.js')).toHaveClass(/\bactive\b/);
        expect(await text()).toContain('x');

        await window.locator('.monaco-editor .view-lines').first().click();
        await window.keyboard.press('ControlOrMeta+z');
        await expect.poll(text).toBe('// loose\n');
    });

    test('Tab leaves the tree', async ({ window }) => {
        await row(window, 'songs').click();
        const inTree = () =>
            window.evaluate(
                () => document.activeElement?.closest('[role="tree"]') != null,
            );
        await expect.poll(inTree).toBe(true);
        await window.keyboard.press('Tab');
        await expect.poll(inTree).toBe(false);
    });

    test('a drag held with Alt still moves', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        await window.keyboard.down('Alt');
        await dragOnto(window, row(window, 'loose.js'), row(window, 'songs'));
        await window.keyboard.up('Alt');

        await expect
            .poll(() => fs.existsSync(path.join(root, 'songs', 'loose.js')))
            .toBe(true);
    });

    test('a folder highlights under a drag, and the space below the rows takes a drop', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        await row(window, 'songs').click();
        const from = (await row(window, 'intro.js').boundingBox())!;
        const folder = (await row(window, 'samples').boundingBox())!;
        const last = (await row(window, 'loose.js').boundingBox())!;
        const x = from.x + 40;
        await window.mouse.move(x, from.y + from.height / 2);
        await window.mouse.down();
        await window.mouse.move(x, folder.y + folder.height / 2, { steps: 8 });
        await expect(row(window, 'samples')).toHaveClass(/\bdrop-target\b/);

        await window.mouse.move(x, last.y + last.height * 3, { steps: 8 });
        await window.mouse.up();
        await expect
            .poll(() => fs.existsSync(path.join(root, 'intro.js')))
            .toBe(true);
        expect(fs.existsSync(path.join(root, 'songs', 'intro.js'))).toBe(false);
    });

    test('a drop just after the list scrolled lands under the pointer', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        const songs = Array.from(
            { length: 80 },
            (_, i) => `s${String(i).padStart(2, '0')}.js`,
        );
        for (const name of songs) {
            fs.writeFileSync(path.join(root, 'songs', name), '');
        }
        await window.getByTitle('Refresh file tree').click();
        await row(window, 'songs').click();
        const source = row(window, 's02.js');
        const from = (await source.boundingBox())!;
        const x = from.x + 40;
        const y = from.y + from.height * 3.5;
        await window.mouse.move(x, from.y + from.height / 2);
        await window.mouse.down();
        await window.mouse.move(x, y, { steps: 8 });
        await window.locator('.workspace-tree').evaluate(async (tree) => {
            const list = [...tree.querySelectorAll('*')].find(
                (el) => el.scrollHeight > el.clientHeight + 200,
            )!;
            list.scrollTop += 60;
            await new Promise((resolve) => setTimeout(resolve, 30));
        });
        await window.mouse.move(x + 1, y);
        await window.mouse.move(x + 2, y);
        await window.mouse.up();
        // The file already is in the folder under the pointer. A drag that
        // did move something would show on disk well within this wait.
        await window.waitForTimeout(500);
        expect(fs.existsSync(path.join(root, 's02.js'))).toBe(false);
        expect(fs.existsSync(path.join(root, 'songs', 's02.js'))).toBe(true);
    });

    test('a renamed file never shows its old name again', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        await row(window, 'loose.js').dblclick();
        await electronApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].webContents.send(
                'ui:on-context-menu-command',
                { command: 'rename', isWorkspaceFile: true, path: 'loose.js' },
            ),
        );
        const input = window.locator('.workspace-tree .rename-input');
        await input.fill('tight.js');
        await window.evaluate(() => {
            const seen = new Set<string>();
            const note = () => {
                for (const el of document.querySelectorAll(
                    '.workspace-tree .tree-name',
                )) {
                    seen.add(el.textContent);
                }
                requestAnimationFrame(note);
            };
            requestAnimationFrame(note);
            Object.assign(window, { namesSeen: seen });
        });
        await input.press('Enter');
        await expect
            .poll(() => fs.existsSync(path.join(root, 'tight.js')))
            .toBe(true);
        await expect(
            window.locator('.file-list li', { hasText: 'tight.js' }),
        ).toHaveCount(1);
        await expect(row(window, 'tight.js')).toHaveClass(/\bactive\b/);
        const seen = await window.evaluate(() => [
            ...(window as unknown as { namesSeen: Set<string> }).namesSeen,
        ]);
        expect(seen).toContain('tight.js');
        expect(seen).not.toContain('loose.js');
    });

    test('a move never overwrites a file of the same name', async ({
        electronApp,
        window,
    }) => {
        const root = await workspaceDir(electronApp);
        fs.writeFileSync(path.join(root, 'songs', 'loose.js'), '// kept\n');
        await dragOnto(window, row(window, 'loose.js'), row(window, 'songs'));

        await expect(window.getByText('already exists')).toBeVisible();
        expect(
            fs.readFileSync(path.join(root, 'songs', 'loose.js'), 'utf8'),
        ).toBe('// kept\n');
        expect(fs.existsSync(path.join(root, 'loose.js'))).toBe(true);
    });

    test('an asset dragged into the editor inserts its path', async ({
        window,
    }) => {
        await row(window, 'loose.js').dblclick();
        await window.evaluate(() => window.__TEST_API__!.setEditorValue('\n'));
        await row(window, 'samples').click();

        await row(window, 'kick.wav').dragTo(
            window.locator('.monaco-editor .view-lines').first(),
        );

        await expect
            .poll(() =>
                window.evaluate(() => window.__TEST_API__!.getEditorValue()),
            )
            .toContain('/samples/kick.wav');
    });

    test('a patch file drags only within the tree, never into the editor', async ({
        window,
    }) => {
        await row(window, 'loose.js').dblclick();
        await window.evaluate(() => {
            window.addEventListener('dragstart', (e) => {
                (window as { lastEffectAllowed?: string }).lastEffectAllowed =
                    e.dataTransfer?.effectAllowed;
            });
        });
        const preview = window.locator('.tree-drag-preview');
        const source = (await row(window, 'loose.js').boundingBox())!;
        const editor = (await window
            .locator('.monaco-editor .view-lines')
            .first()
            .boundingBox())!;

        await window.mouse.move(source.x + 20, source.y + source.height / 2);
        await window.mouse.down();
        await window.mouse.move(source.x + 25, source.y + 4, { steps: 3 });
        await expect(preview).toHaveText('loose.js');

        await window.mouse.move(editor.x + 50, editor.y + 20, { steps: 10 });
        await expect(preview).toHaveCount(0);
        await window.mouse.up();

        expect(
            await window.evaluate(
                () =>
                    (window as { lastEffectAllowed?: string })
                        .lastEffectAllowed,
            ),
        ).toBe('move');
        expect(
            await window.evaluate(() => window.__TEST_API__!.getEditorValue()),
        ).toBe('// loose\n');
    });
});
