/**
 * Shared Playwright fixtures for Electron E2E tests.
 *
 * Provides `electronApp` and `window` fixtures that launch the app once per
 * test file and expose the first BrowserWindow as a Playwright Page.
 *
 * Requirements:
 *   - The Vite main/preload bundles must exist (.vite/build). Run `pnpm start`
 *     once before running E2E.
 *   - Every test starts with window.__TEST_API__ installed.
 */

import {
    test as base,
    expect,
    type Locator,
    type Page,
} from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// Resolve paths relative to the project root
const projectRoot = path.resolve(__dirname, '..');
// In Node, the `electron` package exports the path of the Electron executable.
const electronBin = require('electron') as unknown as string;
const mainEntry = path.join(projectRoot, '.vite', 'build', 'main.cjs');

export type TestFixtures = {
    electronApp: ElectronApplication;
    window: Page;
};

/**
 * Extended Playwright test with `electronApp` and `window` fixtures.
 *
 * Usage:
 *   import { test, expect } from './fixtures';
 *   test('my test', async ({ window }) => { ... });
 */
export const test = base.extend<TestFixtures>({
    // Playwright requires an object-destructured first parameter for fixtures.
    // oxlint-disable-next-line no-empty-pattern
    electronApp: async ({}, provide) => {
        // Create a temp workspace directory so the app doesn't show the
        // "Open Folder" empty-state screen during tests.
        const tmpWorkspace = fs.mkdtempSync(
            path.join(os.tmpdir(), 'modular-e2e-'),
        );
        // Isolated userData: the app holds a single-instance lock there, so
        // sharing the default dir with a running dev session would make the
        // test instance exit immediately (and tests would inherit the dev
        // session's config).
        const tmpUserData = fs.mkdtempSync(
            path.join(os.tmpdir(), 'modular-e2e-data-'),
        );

        const app = await electron.launch({
            args: [mainEntry, `--user-data-dir=${tmpUserData}`],
            executablePath: electronBin,
            env: {
                ...process.env,
                E2E_TEST: '1',
                E2E_WORKSPACE: tmpWorkspace,
                // Open behind the user's active app without taking focus;
                // MODULAR_BACKGROUND_LAUNCH=0 shows the app in front instead.
                MODULAR_BACKGROUND_LAUNCH:
                    process.env.MODULAR_BACKGROUND_LAUNCH ?? '1',
                // Test audio uses a loopback device rather than the speakers
                // and microphone. A device that isn't installed falls back to
                // the system default.
                MODULAR_AUDIO_OUTPUT_DEVICE:
                    process.env.MODULAR_AUDIO_OUTPUT_DEVICE ??
                    'coreaudio:BlackHole64ch_UID',
                MODULAR_AUDIO_INPUT_DEVICE:
                    process.env.MODULAR_AUDIO_INPUT_DEVICE ??
                    'coreaudio:BlackHole64ch_UID',
                // Disable hardware acceleration for CI/headless stability
                ELECTRON_DISABLE_GPU: '1',
                // Prevent the app from trying to restore window positions
                NODE_ENV: 'test',
            },
        });

        // Override the workspace IPC handler in the main process so the
        // renderer sees an open workspace (avoids the "Open Folder" screen).
        // This works even against an already-built main bundle.
        await app.evaluate(({ ipcMain }, workspace) => {
            ipcMain.removeHandler('modular:fs:get-workspace');
            ipcMain.handle('modular:fs:get-workspace', () => ({
                path: workspace,
            }));
        }, tmpWorkspace);

        await provide(app);
        await app.close();

        // Clean up the temp workspace
        fs.rmSync(tmpWorkspace, { recursive: true, force: true });
        fs.rmSync(tmpUserData, { recursive: true, force: true });
    },

    window: async ({ electronApp }, provide) => {
        const window = await electronApp.firstWindow();
        // Wait for the renderer to be fully loaded
        await window.waitForLoadState('domcontentloaded');

        // Reload the page so the renderer picks up the overridden workspace
        // IPC handler (the initial load may have already queried before the
        // override was installed).
        await window.reload();
        await window.waitForLoadState('domcontentloaded');
        await waitForAppReady(window);
        await provide(window);
    },
});

export { expect } from '@playwright/test';

/**
 * Waits until React has installed the test API and the keymap takes keys. An
 * app that never installs the test API fails the test here.
 */
export async function waitForAppReady(window: Page): Promise<void> {
    await window.waitForFunction(
        () =>
            window.__TEST_API__?.getCommandBinding('shoreline.openSettings') !==
            undefined,
        undefined,
        { timeout: 30_000 },
    );
}

/**
 * Open an untitled buffer and wait until its editor is the active one. The
 * test workspace starts empty with no open files, and both `setEditorValue`
 * and `executePatch` are silent no-ops without an active buffer.
 */
export async function openUntitledBuffer(window: Page): Promise<void> {
    const before = await window.evaluate(() =>
        window.__TEST_API__!.getActiveModelUri(),
    );
    await window.evaluate(() => window.__TEST_API__!.newUntitledFile());
    await expect
        .poll(
            () =>
                window.evaluate(() => window.__TEST_API__!.getActiveModelUri()),
            { timeout: 10_000 },
        )
        .not.toBe(before);
    await expect(window.locator('.monaco-editor').first()).toBeVisible();
}

/** Runs `code` in a new buffer and returns the run's result. */
export async function runInNewBuffer(window: Page, code: string) {
    await openUntitledBuffer(window);
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
    expect(
        await window.evaluate(() => window.__TEST_API__!.getEditorValue()),
    ).toBe(code);
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    return window.evaluate(() => window.__TEST_API__!.getLastPatchResult());
}

/** The app's config file, or null while it is missing or half written. */
export async function readAppConfig(
    electronApp: ElectronApplication,
): Promise<Record<string, unknown> | null> {
    const userData = await electronApp.evaluate(({ app }) =>
        app.getPath('userData'),
    );
    try {
        return JSON.parse(
            fs.readFileSync(path.join(userData, 'config.json'), 'utf8'),
        );
    } catch {
        return null;
    }
}

/** Drags the middle of `target` by `by` pixels with the mouse. */
export async function dragBy(
    window: Page,
    target: Locator,
    by: { x: number; y: number },
): Promise<void> {
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await window.mouse.move(x, y);
    await window.mouse.down();
    await window.mouse.move(x + by.x, y + by.y, { steps: 8 });
    await window.mouse.up();
}

/** Opens a Base UI Select trigger and picks the option with exact label `label`. */
export async function chooseSelectOption(
    window: Page,
    trigger: Locator,
    label: string,
): Promise<void> {
    await trigger.click();
    await window.getByRole('option', { exact: true, name: label }).click();
}
