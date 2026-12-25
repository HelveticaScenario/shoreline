/** Two apps of a live session: launching them, and connecting one to the other. */

import { expect, type Page } from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { waitForAppReady } from './fixtures';

const projectRoot = path.resolve(__dirname, '..');
const electronBin = require('electron') as unknown as string;
const mainEntry = path.join(projectRoot, '.vite', 'build', 'main.cjs');

/** A running app, on a workspace and a profile of its own. */
export interface Instance {
    app: ElectronApplication;
    window: Page;
    workspace: string;
    userData: string;
    logs: string[];
    close: () => Promise<void>;
}

export async function launchInstance(
    tag: string,
    workspace: string,
): Promise<Instance> {
    const userData = fs.mkdtempSync(
        path.join(os.tmpdir(), `modular-mp-${tag}-data-`),
    );
    const logs: string[] = [];

    const launchEnv: Record<string, string | undefined> = {
        ...process.env,
        E2E_TEST: '1',
        E2E_WORKSPACE: workspace,
        ELECTRON_DISABLE_GPU: '1',
        MODULAR_AUDIO_INPUT_DEVICE:
            process.env.MODULAR_AUDIO_INPUT_DEVICE ??
            'coreaudio:BlackHole64ch_UID',
        MODULAR_AUDIO_OUTPUT_DEVICE:
            process.env.MODULAR_AUDIO_OUTPUT_DEVICE ??
            'coreaudio:BlackHole64ch_UID',
        MODULAR_BACKGROUND_LAUNCH: process.env.MODULAR_BACKGROUND_LAUNCH ?? '1',
        NODE_ENV: 'test',
    };
    delete launchEnv.ELECTRON_RUN_AS_NODE;

    const app = await electron.launch({
        args: [mainEntry, `--user-data-dir=${userData}`],
        env: launchEnv as Record<string, string>,
        executablePath: electronBin,
    });

    const proc = app.process();
    proc.stdout?.on('data', (chunk) => {
        for (const line of String(chunk).split('\n')) {
            if (line.trim()) {
                logs.push(`[${tag}:main:out] ${line}`);
            }
        }
    });
    proc.stderr?.on('data', (chunk) => {
        for (const line of String(chunk).split('\n')) {
            if (line.trim()) {
                logs.push(`[${tag}:main:err] ${line}`);
            }
        }
    });

    const window = await app.firstWindow();
    window.on('console', (msg) => {
        if (msg.type() === 'error' || msg.type() === 'warning') {
            logs.push(`[${tag}:ren:${msg.type()}] ${msg.text()}`);
        }
    });
    await window.waitForLoadState('domcontentloaded');
    await waitForAppReady(window);

    return {
        app,
        close: async () => {
            await app.close();
            fs.rmSync(userData, { force: true, recursive: true });
        },
        logs,
        userData,
        window,
        workspace,
    };
}

/** Asks to join `roomCode` from the open Session panel. */
export async function joinSession(
    window: Page,
    roomCode: string,
): Promise<void> {
    await window.getByRole('button', { name: 'Join', exact: true }).click();
    await window.locator('input[placeholder*="reef-tide"]').fill(roomCode);
    await window.getByRole('button', { name: 'Join Session' }).click();
}

/** Opens `song.sl` on `host`, hosts a session, and admits `guest` to it.
 *  Returns the session's room code. */
export async function connect(
    host: Instance,
    guest: Instance,
): Promise<string> {
    await host.window.getByText('song.sl').first().click();
    await expect(host.window.locator('.monaco-editor').first()).toBeVisible();

    await host.window.getByRole('button', { name: /^Session/ }).click();
    await host.window.getByRole('button', { name: 'Start Hosting' }).click();

    const roomCodeBtn = host.window.getByRole('button', {
        name: /^Copy room code /,
    });
    await expect(roomCodeBtn).toBeVisible({ timeout: 20_000 });
    const roomCode = (await roomCodeBtn.innerText()).trim();

    await guest.window.getByRole('button', { name: /^Session/ }).click();
    await joinSession(guest.window, roomCode);

    const admitBtn = host.window.getByRole('button', {
        name: 'Admit',
    });
    await expect(admitBtn).toBeVisible({ timeout: 25_000 });
    await admitBtn.click();

    await expect(
        guest.window.getByRole('button', { name: 'Leave Session' }),
    ).toBeVisible({ timeout: 25_000 });

    // Guest automatically receives Host's shared open `song.sl` editor on join!
    await expect(guest.window.locator('.monaco-editor').first()).toBeVisible({
        timeout: 10_000,
    });
    return roomCode;
}
