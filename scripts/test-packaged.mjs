/**
 * Tests a packaged app as a user gets it: its fuses, its UUID, the type checker
 * unpacked beside the archive, one squiggle, one completion and one run in the
 * real window, and nothing left running after it quits.
 *
 *     node scripts/test-packaged.mjs [folder] [--no-launch]
 *
 * `folder` is the one electron-forge packaged, by default this platform's
 * under `out/`. The app runs from a copy in a temporary folder, so it cannot
 * find anything in this checkout. Launching needs a display and an audio
 * output; `--no-launch` checks the files alone.
 *
 * The fuses block Node's inspector, which Playwright's Electron support needs,
 * so this connects to the window over Chromium's own debugging port.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { chromium, expect } from '@playwright/test';
import forgeConfig from '../forge.config.ts';
import { resolveTscExecutable } from '../src/lsp/tscExecutable.ts';
import { hasOwnMachoUuid } from './release/machoUuid.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { productName: PRODUCT } = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
);
const { arch, platform } = process;

const LAUNCH_TIMEOUT_MS = 60_000;
const STEP_TIMEOUT_MS = 30_000;
const QUIT_TIMEOUT_MS = 15_000;

function fail(message) {
    throw new Error(message);
}

/** Waits until `read` answers something other than null, and returns it. */
async function until(what, timeout, read) {
    const deadline = Date.now() + timeout;
    while (true) {
        const value = read();
        if (value !== null) {
            return value;
        }
        if (Date.now() > deadline) {
            fail(`timed out waiting for ${what}`);
        }
        await sleep(200);
    }
}

/** Every running process, as `{ pid, parent, command }`. */
function processes() {
    if (platform === 'win32') {
        const json = execFileSync(
            'powershell',
            [
                '-NoProfile',
                '-Command',
                'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress',
            ],
            { encoding: 'utf8', maxBuffer: 1 << 26 },
        );
        return JSON.parse(json).map((p) => ({
            command: p.CommandLine ?? '',
            parent: p.ParentProcessId,
            pid: p.ProcessId,
        }));
    }
    return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], {
        encoding: 'utf8',
        maxBuffer: 1 << 26,
    })
        .split('\n')
        .flatMap((line) => {
            const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
            return match
                ? [
                      {
                          command: match[3],
                          parent: Number(match[2]),
                          pid: Number(match[1]),
                      },
                  ]
                : [];
        });
}

/** The processes `pid` started, and those they started. */
function descendants(pid) {
    const all = processes();
    const found = [];
    const parents = new Set([pid]);
    for (let grew = true; grew;) {
        grew = false;
        for (const p of all) {
            if (parents.has(p.parent) && !parents.has(p.pid)) {
                parents.add(p.pid);
                found.push(p);
                grew = true;
            }
        }
    }
    return found;
}

/** Where things are inside a packaged folder. */
function layout(folder) {
    const bundle =
        platform === 'darwin'
            ? path.join(
                  folder,
                  fs.readdirSync(folder).find((n) => n.endsWith('.app')) ??
                      fail(`no .app in ${folder}`),
              )
            : folder;
    return {
        bundle,
        executable:
            {
                darwin: path.join(bundle, 'Contents', 'MacOS', PRODUCT),
                win32: path.join(bundle, `${PRODUCT}.exe`),
            }[platform] ?? path.join(bundle, PRODUCT),
        resources:
            platform === 'darwin'
                ? path.join(bundle, 'Contents', 'Resources')
                : path.join(bundle, 'resources'),
    };
}

async function checkFuses(app) {
    const wire = await getCurrentFuseWire(
        platform === 'darwin' ? app.bundle : app.executable,
    );
    const { version: _, ...fuses } = forgeConfig.plugins.find(
        (plugin) => plugin.name === 'fuses',
    ).fusesConfig;
    for (const [fuse, on] of Object.entries(fuses)) {
        const want = on ? FuseState.ENABLE : FuseState.DISABLE;
        if (wire[fuse] !== want) {
            fail(`fuse ${FuseV1Options[fuse]} is not ${on ? 'on' : 'off'}`);
        }
    }
}

/**
 * macOS never offers the local network permission to an app that shares its
 * UUID with another, so the package must not keep Electron's.
 */
function checkUuid(app) {
    if (!hasOwnMachoUuid(app.executable)) {
        fail(`${app.executable} still has Electron's UUID`);
    }
}

/** Runs the type checker that ships outside the archive. */
function checkTsc(app) {
    const tsc = resolveTscExecutable(app.resources, app.resources);
    const version = execFileSync(tsc, ['--version'], { encoding: 'utf8' });
    if (!/^Version \d/.test(version)) {
        fail(`${tsc} answered ${version}`);
    }
    return tsc;
}

/** Checks every file's signature when the app is signed by a team. */
function checkSignature(app) {
    const { stderr } = spawnSync('codesign', ['-dv', app.bundle], {
        encoding: 'utf8',
    });
    if (/TeamIdentifier=(?!not set)/.test(stderr)) {
        execFileSync('codesign', [
            '--verify',
            '--deep',
            '--strict',
            app.bundle,
        ]);
        return true;
    }
    return false;
}

/** Launches the app on its own profile, workspace and temporary folder. */
function launch(app, folders) {
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    return spawn(
        app.executable,
        [
            '--remote-debugging-port=0',
            `--user-data-dir=${folders.profile}`,
            // A Linux folder has no setuid sandbox helper until a package
            // manager installs it.
            ...(platform === 'linux' ? ['--no-sandbox'] : []),
        ],
        {
            env: {
                ...env,
                E2E_WORKSPACE: folders.workspace,
                MODULAR_AUDIO_INPUT_DEVICE:
                    env.MODULAR_AUDIO_INPUT_DEVICE ??
                    'coreaudio:BlackHole64ch_UID',
                MODULAR_AUDIO_OUTPUT_DEVICE:
                    env.MODULAR_AUDIO_OUTPUT_DEVICE ??
                    'coreaudio:BlackHole64ch_UID',
                MODULAR_BACKGROUND_LAUNCH: '1',
                TEMP: folders.temp,
                TMP: folders.temp,
                TMPDIR: folders.temp,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
}

/** The app's window, as a Playwright page. */
async function connect(child, folders) {
    const portFile = path.join(folders.profile, 'DevToolsActivePort');
    const port = await until('the app to open', LAUNCH_TIMEOUT_MS, () => {
        if (child.exitCode !== null || child.signalCode !== null) {
            fail(`the app quit (${child.exitCode ?? child.signalCode})`);
        }
        return fs.existsSync(portFile)
            ? fs.readFileSync(portFile, 'utf8').split('\n')[0]
            : null;
    });
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const [context] = browser.contexts();
    const page = context.pages()[0] ?? (await context.waitForEvent('page'));
    await page.waitForFunction(() => window.__TEST_API__, null, {
        timeout: LAUNCH_TIMEOUT_MS,
    });
    return { browser, page };
}

/** Replaces the patch by typing. */
async function typePatch(page, text) {
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await page.keyboard.type(text);
}

async function checkWindow(page) {
    const within = { timeout: STEP_TIMEOUT_MS };
    await page.evaluate(() => window.__TEST_API__.newUntitledFile());
    await page.waitForSelector('.monaco-editor .view-lines', within);

    const squiggle = page.locator('.monaco-editor .squiggly-error');
    await typePatch(page, "lead: $saw('c3').nope()");
    await expect(squiggle.first()).toBeVisible(within);
    // `map` is known only with the type libraries that ship beside tsc.
    await typePatch(page, 'lead: $saw([0, 1].map((n) => n / 12))');
    await expect(squiggle).toHaveCount(0, within);
    console.log('ok  one squiggle, gone once fixed');

    await typePatch(page, 'lead: $tr909.kic');
    await page.keyboard.press('Control+Space');
    const row = page.locator('.suggest-widget .monaco-list-row', {
        hasText: 'kick',
    });
    await expect(row.first()).toBeVisible(within);
    await page.keyboard.press('Escape');
    console.log('ok  one completion');

    await typePatch(page, "lead: $saw('c3').amp(1)");
    await page.evaluate(() => window.__TEST_API__.executePatch());
    const result = await page.waitForFunction(
        () => window.__TEST_API__.getLastPatchResult(),
        null,
        within,
    );
    const { success, errors } = await result.jsonValue();
    if (!success) {
        fail(`the patch did not run: ${JSON.stringify(errors)}`);
    }
    console.log('ok  one run');
}

/** The type checker the running app started, from outside the archive. */
function checkTscProcess(child, tsc) {
    const running = descendants(child.pid).find((p) =>
        p.command.includes('--lsp'),
    );
    if (!running?.command.includes(tsc)) {
        fail(`the app runs ${running?.command ?? 'no type checker'}`);
    }
}

async function checkQuit(child, page, folders) {
    const started = descendants(child.pid).map((p) => p.pid);
    const isOurs = (p) => started.includes(p.pid);
    await page.evaluate(() => window.close()).catch(() => {});
    await until('the app to quit', QUIT_TIMEOUT_MS, () =>
        child.exitCode === null && child.signalCode === null ? null : true,
    );
    await until('its processes to stop', QUIT_TIMEOUT_MS, () =>
        processes().some(isOurs) ? null : true,
    );
    const left = fs
        .readdirSync(folders.temp)
        .filter((name) => name.includes('lsp'));
    if (left.length > 0) {
        fail(`the app left ${left.join(', ')}`);
    }
}

async function testPackaged(source, { launches }) {
    const temp = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-packaged-')),
    );
    const folders = { app: path.join(temp, 'app') };
    for (const name of ['profile', 'temp', 'workspace']) {
        folders[name] = path.join(temp, name);
        fs.mkdirSync(folders[name]);
    }
    let child = null;
    let log = '';
    try {
        fs.cpSync(source, folders.app, {
            mode: fs.constants.COPYFILE_FICLONE,
            recursive: true,
            verbatimSymlinks: true,
        });
        const app = layout(folders.app);
        await checkFuses(app);
        console.log('ok  fuses');
        const tsc = checkTsc(app);
        console.log('ok  tsc is unpacked and runs');
        if (platform === 'darwin') {
            checkUuid(app);
            console.log('ok  executable UUID');
        }
        if (platform === 'darwin' && checkSignature(app)) {
            console.log('ok  signature');
        }

        if (!launches) {
            return;
        }

        child = launch(app, folders);
        for (const stream of [child.stdout, child.stderr]) {
            stream.on('data', (chunk) => (log += chunk));
        }
        const { browser, page } = await connect(child, folders);
        await checkWindow(page);
        checkTscProcess(child, tsc);
        console.log('ok  the app runs its own tsc');
        await checkQuit(child, page, folders);
        console.log('ok  nothing is left after quitting');
        await browser.close().catch(() => {});
    } catch (error) {
        console.error(log);
        throw error;
    } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
            const started = descendants(child.pid);
            child.kill('SIGKILL');
            for (const { pid } of started) {
                try {
                    process.kill(pid, 'SIGKILL');
                } catch {
                    // Already exited.
                }
            }
        }
        fs.rmSync(temp, { force: true, maxRetries: 5, recursive: true });
    }
}

const args = process.argv.slice(2);
const folder =
    args.find((arg) => !arg.startsWith('--')) ??
    path.join(ROOT, 'out', `${PRODUCT}-${platform}-${arch}`);
await testPackaged(path.resolve(folder), {
    launches: !args.includes('--no-launch'),
});
