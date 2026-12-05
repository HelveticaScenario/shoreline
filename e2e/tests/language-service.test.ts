/**
 * E2E tests for the language server's life in the app: a crash is announced
 * and mended without an error box, what plays goes on meanwhile, runs wait, and
 * quitting leaves nothing behind.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';
import {
    languageServerPid,
    runPatch,
    setPatch,
    startRun,
} from '../patchEditor';
import { IPC_CHANNELS } from '../../src/shared/ipcTypes';
import { SESSION_DIR_PREFIX } from '../../src/shared/languageTooling';

const SQUIGGLE = '.monaco-editor .squiggly-error';

async function expectSquiggle(window: Page): Promise<void> {
    await setPatch(window, `lead: $saw('c3').nope()|`);
    await expect(window.locator(SQUIGGLE).first()).toBeVisible({
        timeout: 20_000,
    });
}

/** Notes every uncaught error, which the app shows in an error box. */
async function watchErrors(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ dialog }) => {
        const errors: string[] = [];
        (globalThis as { uncaught?: string[] }).uncaught = errors;
        process.on('uncaughtExceptionMonitor', (error) =>
            errors.push(String(error)),
        );
        dialog.showErrorBox = (title, content) => {
            errors.push(`${title}: ${content}`);
        };
    });
}

function uncaughtErrors(app: ElectronApplication): Promise<string[]> {
    return app.evaluate(
        () => (globalThis as { uncaught?: string[] }).uncaught ?? [],
    );
}

/** The session folders of the server process `pid`. */
function sessionFolders(pid: number): string[] {
    return fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith(`${SESSION_DIR_PREFIX}${pid}-`))
        .map((name) => path.join(os.tmpdir(), name));
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The tracks whose sound the meters show. */
function soundingTracks(window: Page): Promise<string[]> {
    return window.evaluate(async () => {
        const frames = await window.__TEST_API__!.getVuMeterData();
        return window
            .__TEST_API__!.getVuOutputs()
            .filter(({ moduleId }: { moduleId: string }) =>
                frames.some(
                    (f: { moduleId: string; rms: number[] }) =>
                        f.moduleId === moduleId && f.rms.some((v) => v > 0.01),
                ),
            )
            .map(({ label }: { label: string }) => label)
            .filter((label: string) => label !== 'Main');
    });
}

/** Plays `lead` and waits until it sounds. */
async function play(window: Page): Promise<void> {
    await setPatch(window, `lead: $saw('c3')|`);
    expect(await runPatch(window)).toEqual([]);
    await expect.poll(() => soundingTracks(window)).toContain('lead');
}

/** Makes every server started from now on one that never gets ready. */
async function startSlowServers(app: ElectronApplication): Promise<void> {
    const slow = test.info().outputPath('slow.cjs');
    fs.writeFileSync(
        slow,
        "process.parentPort.on('message', ({ data }) => { if (data.type === 'ping') process.parentPort.postMessage({ id: data.id, type: 'pong' }); });",
    );
    await app.evaluate(({ utilityProcess }, slowServer) => {
        const servers = globalThis as { fork?: typeof utilityProcess.fork };
        servers.fork = utilityProcess.fork.bind(utilityProcess);
        utilityProcess.fork = (_entry, ...rest) =>
            servers.fork!(slowServer, ...rest);
    }, slow);
}

async function startRealServers(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ utilityProcess }) => {
        utilityProcess.fork = (
            globalThis as { fork?: typeof utilityProcess.fork }
        ).fork!;
    });
}

/** Kills the server, and answers the pid of the next. */
async function replaceServer(app: ElectronApplication): Promise<number> {
    const pid = (await languageServerPid(app))!;
    process.kill(pid, 'SIGKILL');
    await expect
        .poll(() => languageServerPid(app), { timeout: 20_000 })
        .not.toBe(pid);
    await expect.poll(() => languageServerPid(app)).not.toBeNull();
    return (await languageServerPid(app))!;
}

/**
 * Counts the runs the main process is handling, which `runsInMain` reads.
 * It wraps the run handler the app registered with `ipcMain.handle`, which
 * asks the language server to compile before its first `await`.
 */
async function countRunsInMain(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (
            ipcMain as unknown as {
                _invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
            }
        )._invokeHandlers;
        const handle = handlers.get(channel)!;
        const runs = globalThis as { runsInMain?: number };
        runs.runsInMain = 0;
        handlers.set(channel, async (...args) => {
            runs.runsInMain!++;
            try {
                return await handle(...args);
            } finally {
                runs.runsInMain!--;
            }
        });
    }, IPC_CHANNELS.DSL_EXECUTE);
}

function runsInMain(app: ElectronApplication): Promise<number> {
    return app.evaluate(
        () => (globalThis as { runsInMain?: number }).runsInMain ?? 0,
    );
}

test.describe('the language server', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
    });

    test('a crash shows a notice, and the next server takes over', async ({
        electronApp,
        window,
    }) => {
        await watchErrors(electronApp);
        await expectSquiggle(window);
        // Every text the notice goes through, however briefly.
        await window.evaluate(() => {
            const texts: string[] = [];
            (globalThis as { notices?: string[] }).notices = texts;
            new MutationObserver(() => {
                const text = document.querySelector(
                    '.language-status-text',
                )?.textContent;
                if (text && texts.at(-1) !== text) {
                    texts.push(text);
                }
            }).observe(document.body, {
                characterData: true,
                childList: true,
                subtree: true,
            });
        });
        const pid = (await languageServerPid(electronApp))!;
        process.kill(pid, 'SIGKILL');
        await expect
            .poll(() => languageServerPid(electronApp), { timeout: 20_000 })
            .not.toBe(pid);
        await expect(window.locator('.language-status')).toHaveCount(0, {
            timeout: 20_000,
        });
        expect(
            await window.evaluate(
                () => (globalThis as { notices?: string[] }).notices,
            ),
        ).toContain('Language service restarting…');
        expect(sessionFolders(pid)).toEqual([]);

        await setPatch(window, `lead: $saw('c3')|`);
        await expect(window.locator(SQUIGGLE)).toHaveCount(0, {
            timeout: 20_000,
        });
        await expectSquiggle(window);
        expect(await uncaughtErrors(electronApp)).toEqual([]);
    });

    test('running out of memory over and over stops it, with Retry', async ({
        electronApp,
        window,
    }) => {
        await watchErrors(electronApp);
        await play(window);
        const hungry = path.join(
            fs.mkdtempSync(path.join(os.tmpdir(), 'modular-e2e-oom-')),
            'hungry.cjs',
        );
        fs.writeFileSync(
            hungry,
            'const kept = []; while (true) kept.push(new Array(1e7).fill(1.5));',
        );
        // Every server runs out of memory, until `roomy` is set.
        await electronApp.evaluate(({ app, utilityProcess }, hungryServer) => {
            const limits = globalThis as { roomy?: boolean };
            const fork = utilityProcess.fork.bind(utilityProcess);
            utilityProcess.fork = (entry, ...rest) =>
                fork(limits.roomy ? entry : hungryServer, ...rest);
            const { pid } = app
                .getAppMetrics()
                .find(({ name }) => name === 'shoreline-lsp')!;
            process.kill(pid, 'SIGKILL');
        }, hungry);
        const banner = window.locator('.language-status-banner');
        await expect(banner).toContainText('Language service stopped', {
            timeout: 30_000,
        });
        expect(await uncaughtErrors(electronApp)).toEqual([]);

        // What plays goes on, and a run says at once why it cannot start.
        await setPatch(window, `bass: $saw('c2')|`);
        expect(await runPatch(window)).toEqual([
            'Could not compile this patch. The language server keeps crashing.',
        ]);
        await expect(window.locator('.error-display')).toBeVisible();
        expect(await soundingTracks(window)).toEqual(['lead']);

        await electronApp.evaluate(() => {
            (globalThis as { roomy?: boolean }).roomy = true;
        });
        await banner.getByRole('button', { name: 'Retry' }).click();
        await expect(banner).toHaveCount(0, { timeout: 20_000 });
        expect(await runPatch(window)).toEqual([]);
        await expect.poll(() => soundingTracks(window)).toEqual(['bass']);
        await expectSquiggle(window);
        fs.rmSync(path.dirname(hungry), { recursive: true });
    });

    test('a run waits for a server that restarts', async ({
        electronApp,
        window,
    }) => {
        await play(window);
        await countRunsInMain(electronApp);
        await startSlowServers(electronApp);
        await replaceServer(electronApp);
        await setPatch(window, `bass: $saw('c2')|`);
        const errors = await startRun(window);
        await expect.poll(() => runsInMain(electronApp)).toBe(1);
        expect(await soundingTracks(window)).toEqual(['lead']);

        await startRealServers(electronApp);
        await replaceServer(electronApp);
        expect(await errors()).toEqual([]);
        await expect.poll(() => soundingTracks(window)).toEqual(['bass']);
    });

    test('Stop cancels a run that waits', async ({ electronApp, window }) => {
        await play(window);
        await countRunsInMain(electronApp);
        await startSlowServers(electronApp);
        await replaceServer(electronApp);
        await setPatch(window, `bass: $saw('c2')|`);
        const before = await window.evaluateHandle(() =>
            window.__TEST_API__!.getLastPatchResult(),
        );
        await startRun(window);
        await expect.poll(() => runsInMain(electronApp)).toBe(1);
        await window.getByRole('button', { name: /Stop/ }).click();
        await expect.poll(() => soundingTracks(window)).toEqual([]);

        // It never starts, though a server comes that compiles what is next.
        await startRealServers(electronApp);
        await replaceServer(electronApp);
        await expect(window.locator('.language-status')).toHaveCount(0, {
            timeout: 20_000,
        });
        await expect.poll(() => runsInMain(electronApp)).toBe(0);
        expect(await soundingTracks(window)).toEqual([]);
        expect(
            await before.evaluate(
                (last) => window.__TEST_API__!.getLastPatchResult() === last,
            ),
        ).toBe(true);
        await play(window);
    });

    test('a run goes on when the server is killed while it compiles', async ({
        electronApp,
        window,
    }) => {
        await play(window);
        await countRunsInMain(electronApp);
        const pid = (await languageServerPid(electronApp))!;
        // A stopped server takes the patch and gives no answer.
        process.kill(pid, 'SIGSTOP');
        await setPatch(window, `bass: $saw('c2')|`);
        const errors = await startRun(window);
        await expect.poll(() => runsInMain(electronApp)).toBe(1);
        expect(await soundingTracks(window)).toEqual(['lead']);
        process.kill(pid, 'SIGKILL');
        expect(await errors()).toEqual([]);
        expect(await languageServerPid(electronApp)).not.toBe(pid);
        await expect.poll(() => soundingTracks(window)).toEqual(['bass']);
    });

    test('quitting leaves no process and no folder', async ({
        electronApp,
        window,
    }) => {
        await expectSquiggle(window);
        const server = (await languageServerPid(electronApp))!;
        const [folder] = sessionFolders(server);
        expect(folder).toBeDefined();
        const checker = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], {
            encoding: 'utf8',
            maxBuffer: 1 << 26,
        })
            .split('\n')
            .map((line) => line.trim().split(/\s+/))
            .filter(
                ([, parent, ...command]) =>
                    Number(parent) === server &&
                    command.join(' ').includes('--lsp'),
            )
            .map(([pid]) => Number(pid));
        expect(checker).toHaveLength(1);

        await electronApp.close();
        await expect
            .poll(() => [server, ...checker].filter(isRunning))
            .toEqual([]);
        expect(fs.existsSync(folder)).toBe(false);
    });
});
