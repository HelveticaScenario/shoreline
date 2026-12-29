/**
 * Live 2-instance Electron E2E test for multiplayer sessions:
 * launches two isolated Shoreline apps (Host + Guest) in the background,
 * connects them over real Hyperswarm, and interactively verifies:
 *  1. Asset pre-sync barrier from stopped with multiple WAV files (36 MB).
 *  2. Cmd+O / Open Workspace cancellation keeps the session connected.
 *  3. Guest slider drag released outside the input still commits to Host.
 *  4. Each edit belongs to its last editor, whose update applies and clears it.
 *  5. Collaborative Undo/Redo (Cmd+Z / Cmd+Shift+Z) across interleaved peer edits.
 *  6. Unfinished code refuses only the update of the peer who wrote it.
 *  7. A guest who leaves orphans its edits, and gets them back on rejoining.
 */

import { test as base, expect, type Page } from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { waitForAppReady } from './fixtures';

const projectRoot = path.resolve(__dirname, '..');
const electronBin = require('electron') as unknown as string;
const mainEntry = path.join(projectRoot, '.vite', 'build', 'main.cjs');

/** Asks to join `roomCode` from the open Session panel. */
async function joinSession(window: Page, roomCode: string): Promise<void> {
    await window.getByRole('button', { name: 'Join', exact: true }).click();
    await window.locator('input[placeholder*="reef-tide"]').fill(roomCode);
    await window.getByRole('button', { name: 'Join Session' }).click();
}

/** Creates a valid 16-bit mono PCM WAV buffer of `numSamples` samples. */
function makeWavBuffer(numSamples: number, sampleRate = 48_000): Buffer {
    const dataSize = numSamples * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < numSamples; i++) {
        const sample = Math.round(Math.sin(i * 0.05) * 16_000);
        buf.writeInt16LE(sample, 44 + i * 2);
    }
    return buf;
}

interface LaunchedInstance {
    app: ElectronApplication;
    window: Page;
    workspace: string;
    userData: string;
    logs: string[];
    close: () => Promise<void>;
}

async function launchInstance(
    tag: string,
    workspace: string,
): Promise<LaunchedInstance> {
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

type Instance = Awaited<ReturnType<typeof launchInstance>>;

/** Opens `song.sl` on `host`, hosts a session, and admits `guest` to it.
 *  Returns the session's room code. */
async function connect(host: Instance, guest: Instance): Promise<string> {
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

/**
 * Puts the caret at the end of the first line of code containing `lineText`.
 * It looks in the code, as a line on screen also shows what still plays.
 */
async function caretAtEndOfLine(window: Page, lineText: string): Promise<void> {
    await expect
        .poll(
            () =>
                window.evaluate((text) => {
                    const editor = window
                        .monaco!.editor.getEditors()
                        .find((each) => each.getDomNode()?.closest('main'));
                    const model = editor?.getModel();
                    const at = model
                        ?.getLinesContent()
                        .findIndex((line) => line.includes(text));
                    if (!editor || !model || at === undefined || at < 0) {
                        return false;
                    }
                    const lineNumber = at + 1;
                    const column = model.getLineMaxColumn(lineNumber);
                    editor.setPosition({ column, lineNumber });
                    editor.revealLineInCenterIfOutsideViewport(lineNumber);
                    editor.focus();
                    return true;
                }, lineText),
            { message: `a line with ${lineText}`, timeout: 5_000 },
        )
        .toBe(true);
}

/** Types `insertion` at the end of the line of code containing `lineText`. */
async function typeAtEndOfLine(
    window: Page,
    lineText: string,
    insertion: string,
): Promise<void> {
    await caretAtEndOfLine(window, lineText);
    await window.keyboard.type(insertion, { delay: 10 });
}

base.describe('Multiplayer 2-instance E2E', () => {
    base.setTimeout(120_000);

    base(
        'verifies asset sync, Cmd+O cancel, guest slider, edit ownership, folding, undo/redo, and buffer visuals',
        async () => {
            const hostWs = fs.mkdtempSync(
                path.join(os.tmpdir(), 'modular-mp-host-ws-'),
            );
            const guestWs = fs.mkdtempSync(
                path.join(os.tmpdir(), 'modular-mp-guest-ws-'),
            );
            fs.mkdirSync(path.join(hostWs, 'wavs'), { recursive: true });
            fs.writeFileSync(
                path.join(hostWs, 'wavs', 'kick.wav'),
                makeWavBuffer(1_500_000), // ~3 MB
            );
            fs.writeFileSync(
                path.join(hostWs, 'wavs', 'alan2.wav'),
                makeWavBuffer(8_000_000), // ~16 MB
            );
            const patchCode = [
                '$setTempo(120)',
                'const kickWav = `/wavs/kick.wav`',
                'const alan2 = `/wavs/alan2.wav`',
                'const scale = "c3(min)"',
                'const melody = $`0 2 4`.scale(scale)',
                'kick: $sampler(kickWav, $`x ~ x ~`)',
                '  .amp($slider("level", 3, 0, 5))',
                '  .track({ gain: 4 })',
                'alan: $sampler(alan2, 1, { mode: "loop" })',
                '  .track({ gain: 3 })',
                'lead: $saw(melody)',
                '  .lpf($slider("cutoff", 1200, 100, 5000))',
                '  .track({ gain: 3.5 })',
                "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
                '  crossFm:2,',
                '  fold:8',
                '}).reverb(2)',
                '',
            ].join('\n');
            fs.writeFileSync(path.join(hostWs, 'song.sl'), patchCode, 'utf8');

            const [host, guest] = await Promise.all([
                launchInstance('host', hostWs),
                launchInstance('guest', guestWs),
            ]);

            const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

            try {
                // ── 0. Connect Host + Guest ─────────────────────────────────
                const roomCode = await connect(host, guest);
                await expect
                    .poll(
                        () =>
                            guest.window.evaluate(() =>
                                window.__TEST_API__!.getEditorValue(),
                            ),
                        { timeout: 10_000 },
                    )
                    .toContain('kick: $sampler(kickWav,');

                // ── 1. Asset pre-sync from stopped ──────────────────────────
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window.evaluate(() =>
                                window.__TEST_API__!.isClockRunning(),
                            ),
                        { timeout: 30_000 },
                    )
                    .toBe(true);
                await expect
                    .poll(
                        () =>
                            guest.window.evaluate(() =>
                                window.__TEST_API__!.isClockRunning(),
                            ),
                        { timeout: 30_000 },
                    )
                    .toBe(true);

                // ── 2. Cmd+O canceled keeps session alive ───────────────────
                await host.app.evaluate(({ dialog }) => {
                    dialog.showOpenDialog = async () => ({
                        canceled: true,
                        filePaths: [],
                    });
                });
                await host.window.keyboard.press(`${mod}+o`);
                await host.window.waitForTimeout(400);
                await expect(
                    host.window.getByRole('button', { name: 'Leave Session' }),
                ).toBeVisible();
                await expect(
                    guest.window.getByRole('button', { name: /^Session/ }),
                ).toHaveAttribute('title', /connected/i);

                // ── 3. Guest slider drag released outside input commits ─────
                await guest.window
                    .getByRole('button', { name: 'Control' })
                    .click();
                const cutoffSlider = guest.window
                    .locator('.slider-control', { hasText: 'cutoff' })
                    .locator('input[type="range"]');
                await expect(cutoffSlider).toBeVisible({ timeout: 10_000 });
                const box = (await cutoffSlider.boundingBox())!;
                // Press on slider, drag right, then move 140px BELOW slider and release outside!
                await guest.window.mouse.move(
                    box.x + box.width * 0.4,
                    box.y + box.height / 2,
                );
                await guest.window.mouse.down();
                await guest.window.mouse.move(
                    box.x + box.width * 0.85,
                    box.y + box.height / 2,
                    { steps: 6 },
                );
                // Mid-drag (before release) both editors follow the slider.
                for (const { window: page } of [guest, host]) {
                    await expect
                        .poll(
                            () =>
                                page.evaluate(() =>
                                    window.__TEST_API__!.getEditorValue(),
                                ),
                            { timeout: 5_000 },
                        )
                        .not.toContain('$slider("cutoff", 1200,');
                }

                await guest.window.mouse.move(
                    box.x + box.width * 0.85,
                    box.y + 140,
                    { steps: 4 },
                );
                await guest.window.mouse.up();

                await expect
                    .poll(
                        () =>
                            host.window.evaluate(() =>
                                window.__TEST_API__!.getEditorValue(),
                            ),
                        { timeout: 10_000 },
                    )
                    .not.toContain('$slider("cutoff", 1200,');

                // ── 4. Granular semantic claims, in-code dirty/owner outlines, revert auto-unclaim, last-editor-wins, & selective apply ──
                // Host edits `lead`'s gain (`3.5` -> `4.2`) -> auto-claims `track:lead::track.gain` & shows in-code outline
                await caretAtEndOfLine(host.window, '.track({ gain: 3.5 })');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.type('4.2', { delay: 10 });

                // Host sees self dirty outline on `4.2`; Guest sees other-peer dirty outline!
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--self')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest edits the same value -> it becomes Guest's on both peers.
                await caretAtEndOfLine(guest.window, '.track({ gain: 4.2 })');
                for (let i = 0; i < 3; i++) {
                    await guest.window.keyboard.press('ArrowLeft');
                }
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('3', { delay: 10 });
                await expect(
                    guest.window
                        .locator('.cdr.shoreline-dirty-span--self')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window.locator('.cdr.shoreline-dirty-span--self'),
                ).toHaveCount(0);

                // Guest's update applies it and clears its outline on both.
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                for (const peer of [host, guest]) {
                    await expect(
                        peer.window.locator('.cdr.shoreline-dirty-span'),
                    ).toHaveCount(0, { timeout: 10_000 });
                }

                // ── 5. Granular multi-peer edits on the SAME track (`kick:`), revert auto-unclaim, last-editor-wins, & selective apply ──
                // Host edits `kick`'s inline pattern (`x ~ x ~` -> `x ~ x x`)
                await caretAtEndOfLine(host.window, 'kick: $sampler(kickWav,');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.type('x', { delay: 10 });
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('$`x ~ x x`');

                // Guest edits TWO DIFFERENT facets on the SAME `kick` track: mute (`_kick:`) AND `gain: 4` -> `gain: 2.5`!
                await caretAtEndOfLine(guest.window, '.track({ gain: 4 })');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('2.5', { delay: 10 });

                await caretAtEndOfLine(guest.window, 'kick: $sampler(kickWav,');
                await guest.window.keyboard.press('Home');
                await guest.window.keyboard.type('_', { delay: 10 });

                // Both peers see BOTH self-owned AND other-owned dirty outlines inside `kick:` simultaneously!
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--self')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest reverts `gain: 2.5` BACK to `4` -> Guest's `gain` facet auto-releases!
                await caretAtEndOfLine(guest.window, '.track({ gain: 2.5 })');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('4', { delay: 10 });
                // Only the mute is left of Guest's edits.
                await expect(
                    guest.window.locator('.cdr.shoreline-dirty-span--self'),
                ).toHaveCount(1, { timeout: 10_000 });

                // Guest re-edits `gain: 4` -> `gain: 2.5`, then Host edits `_kick:` -> `S_kick:` (last editor wins on `state`!)
                await caretAtEndOfLine(guest.window, '.track({ gain: 4 })');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('2.5', { delay: 10 });
                await expect(
                    guest.window.locator('.cdr.shoreline-dirty-span--self'),
                ).toHaveCount(2, { timeout: 10_000 });

                await caretAtEndOfLine(host.window, '_kick: $sampler(kickWav,');
                await host.window.keyboard.press('Home');
                await host.window.keyboard.type('S', { delay: 10 });
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('S_kick:');

                // Host presses Cmd+Enter -> applies ONLY Host's owned facets (`pattern` + `state`),
                // leaving Guest's `gain: 2.5` dirty & claimed by Guest!
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                // Guest's `gain: 2.5` MUST still show as dirty & owned by Guest!
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window
                        .locator('.cdr.shoreline-dirty-span--self')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest presses Cmd+Enter -> Guest's `gain: 2.5` applies cleanly & all dirty highlights clear!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 5b. Concurrent edits on `keys: $enosc(..., { crossFm:2, fold:8 }).reverb(2)` ──
                // Guest edits `.reverb(2)` -> `.reverb(4)` while Host has yet to finish `crossFm`.
                await caretAtEndOfLine(host.window, 'crossFm:2,');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('Backspace');
                // Guest edits while the text of `keys:` does not parse.
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('crossFm:,');

                // While `keys:` is unfinished, Guest changes `.reverb(2)` -> Backspace -> `4`!
                await caretAtEndOfLine(guest.window, '.reverb(2)');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('4', { delay: 10 });
                await expect
                    .poll(() =>
                        host.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('}).reverb(4)');

                // Host now finishes typing `3` in `crossFm:3,`
                await caretAtEndOfLine(host.window, 'crossFm:,');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.type('3', { delay: 10 });
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('crossFm:3,');

                // BOTH peers MUST see exactly 1 self-owned dirty span, 1 other-owned dirty span, and 0 unclaimed!
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.cdr.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Host applies ONLY `crossFm:3` -> Host's dirty span clears while Guest's `.reverb(4)` stays dirty & owned by Guest!
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Guest applies `.reverb(4)` -> all dirty spans clear on both peers!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 5c. Structural module add/remove on `keys:` alongside concurrent param edit ──
                // Host changes `fold:8` -> `fold:5` while Guest appends `.lpf(800)` to `.reverb(4)`!
                await caretAtEndOfLine(host.window, 'fold:8');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.type('5', { delay: 10 });

                await caretAtEndOfLine(guest.window, '.reverb(4)');
                await guest.window.keyboard.type('.lpf(800)', { delay: 10 });
                await expect
                    .poll(() =>
                        host.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('.reverb(4).lpf(800)');

                // Host owns `fold` (self) and Guest owns added `.lpf(800)` (other on Host, self on Guest)!
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Host applies ONLY `fold:5` -> Guest's added `.lpf(800)` stays dirty & owned by Guest!
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Guest applies `.lpf(800)`, then deletes `.lpf(800)` -> it shows as a ghost, as it still plays
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.cdr.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                await caretAtEndOfLine(guest.window, '.reverb(4).lpf(800)');
                for (let i = 0; i < '.lpf(800)'.length; i++) {
                    await guest.window.keyboard.press('Backspace');
                }
                await expect(
                    host.window
                        .locator('.shoreline-playing-ghost--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window
                        .locator('.shoreline-playing-ghost--self')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest applies removal -> removal indicator clears on both peers!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-playing-ghost')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 5d. An edit that a peer edits and undoes is its performer's again ──
                const dirty = ({ window }: Instance, whose: string) =>
                    window.locator(`.cdr.shoreline-dirty-span--${whose}`);
                const sees = async (
                    instance: Instance,
                    self: number,
                    other: number,
                ) => {
                    await expect(dirty(instance, 'self')).toHaveCount(self, {
                        timeout: 10_000,
                    });
                    await expect(dirty(instance, 'other')).toHaveCount(other, {
                        timeout: 10_000,
                    });
                };
                const SCALE = 'const scale = "c3(min)"';
                await typeAtEndOfLine(
                    host.window,
                    SCALE,
                    '\ndust: $noise().amp(1)',
                );
                await sees(host, 1, 0);
                await sees(guest, 0, 1);

                // Guest comments Host's track out, and Host plays another below it.
                await caretAtEndOfLine(guest.window, 'dust: $noise().amp(1)');
                await guest.window.keyboard.press('Home');
                await guest.window.keyboard.type('// ', { delay: 10 });
                await sees(host, 0, 0);
                await typeAtEndOfLine(
                    host.window,
                    '// dust: $noise().amp(1)',
                    '\nmist: $noise().amp(1)',
                );
                await sees(host, 1, 0);
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await sees(host, 0, 0);

                // Guest presses Cmd+Z -> the track is Host's, and Host's update plays it.
                await guest.window.keyboard.press(`${mod}+z`);
                await sees(host, 1, 0);
                await sees(guest, 0, 1);
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await sees(host, 0, 0);
                await sees(guest, 0, 0);

                // Host takes both out again.
                await caretAtEndOfLine(host.window, 'mist: $noise().amp(1)');
                for (const line of ['mist', 'dust']) {
                    for (const _ of `\n${line}: $noise().amp(1)`) {
                        await host.window.keyboard.press('Backspace');
                    }
                }
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect(
                    host.window.locator('.shoreline-playing-ghost'),
                ).toHaveCount(0, { timeout: 10_000 });

                // ── 6. Collaborative Undo / Redo across interleaved peer edits ──
                // Scroll both editors back to top before testing lines near the top of `song.sl`.
                await host.window.keyboard.press('PageUp');
                await guest.window.keyboard.press('PageUp');
                // Host types a unique marker at end of `lead:` header line
                await typeAtEndOfLine(
                    host.window,
                    'lead: $saw(melody)',
                    ' /*H*/',
                );
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('/*H*/');

                // Guest types a unique marker ABOVE `lead:` in `kick:` (shifting lines/offsets!)
                await typeAtEndOfLine(
                    guest.window,
                    'S_kick: $sampler(kickWav,',
                    ' /*G*/',
                );
                await expect
                    .poll(() =>
                        host.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('/*G*/');

                // Host presses Cmd+Z -> MUST undo ONLY `/*H*/` and keep `/*G*/` intact!
                await caretAtEndOfLine(host.window, 'lead: $saw(melody)');
                await host.window.keyboard.press(`${mod}+z`);
                await expect
                    .poll(() =>
                        host.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .not.toContain('/*H*/');
                const afterUndo = await host.window.evaluate(() =>
                    window.__TEST_API__!.getEditorValue(),
                );
                expect(afterUndo).toContain('/*G*/');

                // Host presses Cmd+Shift+Z -> MUST redo `/*H*/` cleanly while keeping `/*G*/`!
                await host.window.keyboard.press(`${mod}+Shift+z`);
                await expect
                    .poll(() =>
                        host.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('/*H*/');
                const afterRedo = await host.window.evaluate(() =>
                    window.__TEST_API__!.getEditorValue(),
                );
                expect(afterRedo).toContain('/*G*/');

                // ── 7. Unfinished code refuses only its author's update ─────
                await typeAtEndOfLine(
                    host.window,
                    'const scale = "c3(min)"',
                    ' + (',
                );
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('"c3(min)" + (');
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect(host.window.locator('.error-display')).toBeVisible(
                    { timeout: 10_000 },
                );

                // Guest's own edit still lands, and Guest sees no error.
                await caretAtEndOfLine(guest.window, 'fold:5');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('6', { delay: 10 });
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            guest.window.evaluate(() =>
                                JSON.stringify(
                                    window.__TEST_API__!.getLastPatchResult(),
                                ),
                            ),
                        { timeout: 10_000 },
                    )
                    .toMatch(/"fold":6\b/);
                await expect(
                    guest.window.locator('.error-display'),
                ).toHaveCount(0);
                expect(
                    await host.window.evaluate(() =>
                        window.__TEST_API__!.isClockRunning(),
                    ),
                ).toBe(true);

                // ── 8. Leaving orphans pending edits; rejoining returns them ──
                await caretAtEndOfLine(guest.window, 'fold:6');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('7', { delay: 10 });
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await guest.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
                await guest.window
                    .getByRole('button', { name: 'Leave Session' })
                    .click();
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--orphaned')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window.locator('.cdr.shoreline-dirty-span--other'),
                ).toHaveCount(0);

                await joinSession(guest.window, roomCode);
                const admitBtn = host.window.getByRole('button', {
                    name: 'Admit',
                });
                await expect(admitBtn).toBeVisible({ timeout: 25_000 });
                await admitBtn.click();
                await expect(
                    guest.window
                        .locator('.cdr.shoreline-dirty-span--self')
                        .first(),
                ).toBeVisible({ timeout: 25_000 });
                await expect(
                    host.window
                        .locator('.cdr.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window.locator('.cdr.shoreline-dirty-span--orphaned'),
                ).toHaveCount(0);

                // ── 9. Shared untitled buffers & synchronized open/close editors ──
                // Host creates a new untitled buffer (`Cmd+N`) -> Guest automatically receives `Untitled-1` in Open Editors!
                await host.window.keyboard.press(`${mod}+n`);
                await guest.window
                    .getByRole('button', { name: 'Explorer' })
                    .click();
                const guestUntitledItem = guest.window
                    .locator('.buffer-item', { hasText: /untitled-1/i })
                    .first();
                await expect(guestUntitledItem).toBeVisible({
                    timeout: 10_000,
                });

                // Host edits the shared untitled buffer -> Guest switches to it and sees the live Yjs content!
                await host.window
                    .locator('.monaco-editor .view-line')
                    .first()
                    .click();
                await host.window.keyboard.press('End');
                await host.window.keyboard.type(' // shared-untitled', {
                    delay: 10,
                });
                await guestUntitledItem.click();
                await expect
                    .poll(
                        () =>
                            guest.window.evaluate(() =>
                                window.__TEST_API__!.getEditorValue(),
                            ),
                        { timeout: 10_000 },
                    )
                    .toContain('// shared-untitled');

                // Only the Host saves: the Guest's shortcut says so, and its Save menu item is off.
                await guest.window.keyboard.press(`${mod}+s`);
                await expect(
                    guest.window.getByText('Only the host can save files'),
                ).toBeVisible();
                const saveEnabled = ({ app }: Instance) =>
                    app.evaluate(
                        ({ Menu }) =>
                            Menu.getApplicationMenu()?.getMenuItemById('save')
                                ?.enabled,
                    );
                expect(await saveEnabled(guest)).toBe(false);
                expect(await saveEnabled(host)).toBe(true);
                expect(fs.readdirSync(hostWs).sort()).toEqual([
                    '.shoreline',
                    'song.sl',
                    'wavs',
                ]);

                // Guest asks to close the edited `untitled-1` -> it stays open until the Host answers.
                await host.window
                    .getByRole('button', { name: 'Explorer' })
                    .click();
                const hostUntitledItem = host.window.locator('.buffer-item', {
                    hasText: /untitled-1/i,
                });
                const closePrompt = host.window.getByRole('alert', {
                    name: 'Close untitled-1?',
                });
                await guestUntitledItem.locator('.close-button').click();
                await expect(closePrompt).toContainText(
                    'asked to close untitled-1. Save changes?',
                );
                await expect(guestUntitledItem).toBeVisible();
                await closePrompt
                    .getByRole('button', { name: 'Cancel' })
                    .click();
                await expect(
                    guest.window.getByText('The host kept untitled-1 open'),
                ).toBeVisible();
                await expect(closePrompt).toHaveCount(0);
                await expect(guestUntitledItem).toBeVisible();

                await guestUntitledItem.locator('.close-button').click();
                await closePrompt
                    .getByRole('button', { name: "Don't Save" })
                    .click();
                await expect(guestUntitledItem).toHaveCount(0, {
                    timeout: 10_000,
                });
                await expect(hostUntitledItem).toHaveCount(0);
                await expect(closePrompt).toHaveCount(0);

                // The Host saves on the Guest's request: the edits reach the disk and the tab closes for both.
                const songItem = ({ window }: Instance) =>
                    window.locator('.buffer-item', { hasText: 'song.sl' });
                await songItem(guest).click();
                await guest.window.locator('.view-line').first().click();
                await guest.window.keyboard.press('Home');
                await guest.window.keyboard.insertText('// from the guest ');
                const songPath = path.join(hostWs, 'song.sl');
                await songItem(guest).hover();
                await songItem(guest).locator('.close-button').click();
                await host.window
                    .getByRole('alert', { name: 'Close song.sl?' })
                    .getByRole('button', { exact: true, name: 'Save' })
                    .click();
                for (const peer of [host, guest]) {
                    await expect(songItem(peer)).toHaveCount(0);
                }
                expect(fs.readFileSync(songPath, 'utf8')).toContain(
                    '// from the guest ',
                );
            } catch (err) {
                if (host.logs.length > 0) {
                    console.log('--- HOST LOGS ---\n' + host.logs.join('\n'));
                }
                if (guest.logs.length > 0) {
                    console.log('--- GUEST LOGS ---\n' + guest.logs.join('\n'));
                }
                throw err;
            } finally {
                await host.close();
                await guest.close();
                fs.rmSync(hostWs, { force: true, recursive: true });
                fs.rmSync(guestWs, { force: true, recursive: true });
            }
        },
    );

    base(
        "a guest reads and stars in the host's history, and restoring into the shared buffer asks first",
        async () => {
            const workspaces = ['host', 'guest'].map((tag) =>
                fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
            );
            fs.writeFileSync(
                path.join(workspaces[0], 'song.sl'),
                "bass: $saw('c2')\n",
                'utf8',
            );
            const [host, guest] = await Promise.all([
                launchInstance('host', workspaces[0]),
                launchInstance('guest', workspaces[1]),
            ]);
            const play = async ({ window }: Instance, code: string) => {
                await window.evaluate(async (text) => {
                    window.__TEST_API__!.setEditorValue(text);
                    await window.__TEST_API__!.executePatch();
                }, code);
            };
            try {
                // The guest's own jam, set aside while in the session.
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.newUntitledFile(),
                );
                await expect(
                    guest.window.locator('.monaco-editor').first(),
                ).toBeVisible();
                await play(guest, "jam: $saw('a2')\n");
                const updatesOf = ({ window }: Instance, patch: string) =>
                    window.evaluate(
                        async (at) =>
                            (await window.electronAPI.history.get(at))?.rows
                                .length,
                        patch,
                    );
                const jam = () => updatesOf(guest, 'untitled-1');
                await expect.poll(jam).toBe(1);

                await connect(host, guest);
                await play(host, "bass: $saw('c2')\n");
                // The history has only what was heard, which an update that
                // the next one replaces as the audio starts never is.
                const song = path.join(workspaces[0], 'song.sl');
                await expect
                    .poll(() => updatesOf(host, song), { timeout: 20_000 })
                    .toBe(1);
                await play(host, "bass: $saw('c3')\n");
                for (const { window } of [host, guest]) {
                    await window
                        .getByRole('button', { name: 'History' })
                        .click();
                    await expect(window.locator('.history-row')).toHaveCount(
                        2,
                        { timeout: 20_000 },
                    );
                }
                await play(guest, "bass: $saw('c3')\nlead: $sine('c5')\n");

                for (const { window } of [host, guest]) {
                    const rows = window.locator('.history-row');
                    await expect(rows).toHaveCount(3, { timeout: 20_000 });
                    await expect(rows.nth(0)).toContainText('+lead');
                    const names = await rows
                        .locator('.history-row-by')
                        .allTextContents();
                    expect(new Set(names).size).toBe(2);
                    expect(names[1]).toBe(names[2]);
                }

                // The host saves, which stars what plays for everyone.
                await host.window.locator('.monaco-editor').first().click();
                await host.window.keyboard.press('ControlOrMeta+s');
                for (const { window } of [host, guest]) {
                    await expect(
                        window.locator('.history-row').first(),
                    ).toHaveAttribute('data-starred', 'true');
                }

                await guest.window.locator('.history-row').nth(1).click();
                const preview = guest.window.getByLabel('History preview');
                await expect(preview).toContainText("bass: $saw('c3')");
                await expect(
                    preview.getByRole('button', { name: 'Restore' }),
                ).toHaveCount(0);

                // The guest's sketch hasn't played; the host may keep it.
                const sketch =
                    "bass: $saw('c3')\nlead: $sine('c5')\npad: $sine('e4')\n";
                const text = ({ window }: Instance) =>
                    window.evaluate(() =>
                        window.__TEST_API__!.getEditorValue(),
                    );
                await guest.window.keyboard.press('Escape');
                await expect(preview).toHaveCount(0);
                await guest.window.evaluate(
                    (code) => window.__TEST_API__!.setEditorValue(code),
                    sketch,
                );
                await expect.poll(() => text(host)).toBe(sketch);
                await host.window.locator('.history-row').nth(2).click();
                const restore = host.window
                    .getByLabel('History preview')
                    .getByRole('button', { name: 'Restore' });
                host.window.once('dialog', (dialog) => dialog.dismiss());
                await restore.click();
                expect(await text(host)).toBe(sketch);
                host.window.once('dialog', (dialog) => dialog.accept());
                await restore.click();
                await expect.poll(() => text(guest)).toBe("bass: $saw('c2')\n");
                expect(
                    fs.existsSync(path.join(workspaces[1], '.shoreline')),
                ).toBe(false);

                await guest.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
                await guest.window
                    .getByRole('button', { name: 'Leave Session' })
                    .click();
                await expect.poll(() => text(guest)).toBe("jam: $saw('a2')\n");
                await expect.poll(jam).toBe(1);
            } finally {
                await Promise.all([host.close(), guest.close()]);
                for (const ws of workspaces) {
                    fs.rmSync(ws, { force: true, recursive: true });
                }
            }
        },
    );

    base(
        'a window that reloads while playing keeps its mixer and hears its peers',
        async () => {
            const workspaces = ['host', 'guest'].map((tag) =>
                fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
            );
            fs.writeFileSync(
                path.join(workspaces[0], 'song.sl'),
                [
                    "bass: $saw('c2').track({ gain: 3 })",
                    "lead: $saw('c3').track({ gain: 3 })",
                    '',
                ].join('\n'),
                'utf8',
            );
            const [host, guest] = await Promise.all([
                launchInstance('host', workspaces[0]),
                launchInstance('guest', workspaces[1]),
            ]);
            /** The tracks `peer`'s mixer shows soloed; null without tracks. */
            const soloed = ({ window }: Instance) =>
                window.evaluate(() => {
                    const outputs = window.__TEST_API__!.getVuOutputs();
                    return outputs.length === 0
                        ? null
                        : outputs.filter((o) => o.solo).map((o) => o.key);
                });
            const toggleSolo = ({ window }: Instance, key: string) =>
                window.evaluate(
                    (track) => window.__TEST_API__!.toggleVuSolo(track),
                    key,
                );
            /** How far `peer`'s engine has played, and the last update it applied. */
            const reached = ({ window }: Instance) =>
                window.evaluate(async () => {
                    const { bar, barPhase, lastAppliedUpdateId } =
                        await window.electronAPI.synthesizer.getTransportState();
                    return { bar: bar + barPhase, update: lastAppliedUpdateId };
                });
            const barReached = async (peer: Instance) =>
                (await reached(peer)).bar;
            try {
                await connect(host, guest);
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                for (const peer of [host, guest]) {
                    await expect
                        .poll(() => soloed(peer), { timeout: 30_000 })
                        .toEqual([]);
                }

                for (const [reloaded, other] of [
                    [guest, host],
                    [host, guest],
                ]) {
                    await toggleSolo(other, 'lead');
                    await expect.poll(() => soloed(reloaded)).toEqual(['lead']);

                    await expect
                        .poll(() => barReached(reloaded), { timeout: 30_000 })
                        .toBeGreaterThan(0);
                    await reloaded.window.reload();
                    await waitForAppReady(reloaded.window);
                    await expect
                        .poll(() => soloed(reloaded), { timeout: 10_000 })
                        .toEqual(['lead']);

                    await toggleSolo(other, 'lead');
                    await expect.poll(() => soloed(reloaded)).toEqual([]);
                    await toggleSolo(reloaded, 'bass');
                    await expect.poll(() => soloed(other)).toEqual(['bass']);
                    await toggleSolo(reloaded, 'bass');
                    await expect.poll(() => soloed(other)).toEqual([]);

                    // The next run goes on from the bar the patch reached.
                    const before = await reached(reloaded);
                    await reloaded.window.evaluate(() =>
                        window.__TEST_API__!.executePatch(),
                    );
                    await expect
                        .poll(async () => (await reached(reloaded)).update, {
                            timeout: 30_000,
                        })
                        .toBeGreaterThan(before.update);
                    expect(await barReached(reloaded)).toBeGreaterThanOrEqual(
                        before.bar,
                    );
                }
            } finally {
                await Promise.all([host.close(), guest.close()]);
                for (const ws of workspaces) {
                    fs.rmSync(ws, { force: true, recursive: true });
                }
            }
        },
    );

    base(
        'an update offers the edits it needs, waits for no broken code, and formatting takes no edits',
        async () => {
            const workspaces = ['host', 'guest'].map((tag) =>
                fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
            );
            fs.writeFileSync(
                path.join(workspaces[0], 'song.sl'),
                [
                    'const level = 3',
                    "bass: $saw('c2').track({ gain: level })",
                    "lead: $saw('c3').track({ gain: 1 + 2 })",
                    "hat:$noise('pink').track({gain:1})",
                    '',
                ].join('\n'),
                'utf8',
            );
            const [host, guest] = await Promise.all([
                launchInstance('host', workspaces[0]),
                launchInstance('guest', workspaces[1]),
            ]);
            const textOf = ({ window }: Instance) =>
                window.evaluate(() => window.__TEST_API__!.getEditorValue());
            const update = ({ window }: Instance) =>
                window.evaluate(() => window.__TEST_API__!.executePatch());
            const played = ({ window }: Instance) =>
                window.evaluate(() =>
                    JSON.stringify(window.__TEST_API__!.getLastPatchResult()),
                );
            const press = async (
                peer: Instance,
                key: string,
                times: number,
            ) => {
                for (let i = 0; i < times; i += 1) {
                    await peer.window.keyboard.press(key);
                }
            };
            try {
                await connect(host, guest);
                await update(host);

                // Guest adds a const, and Host uses it.
                await typeAtEndOfLine(
                    guest.window,
                    'const level = 3',
                    '\nconst cutoff = 400',
                );
                await expect
                    .poll(() => textOf(host))
                    .toContain('const cutoff = 400');
                await caretAtEndOfLine(host.window, "bass: $saw('c2')");
                await press(
                    host,
                    'ArrowLeft',
                    '.track({ gain: level })'.length,
                );
                await host.window.keyboard.type('.lpf(cutoff)', { delay: 10 });
                await expect
                    .poll(() => textOf(guest))
                    .toContain("$saw('c2').lpf(cutoff).track");

                // Guest leaves code elsewhere that cannot be read.
                await caretAtEndOfLine(guest.window, 'gain: 1 + 2');
                await press(guest, 'ArrowLeft', ' 2 })'.length);
                await guest.window.keyboard.press('Backspace');
                await expect.poll(() => textOf(host)).toContain('gain: 1  2 }');

                // Host's update needs only the const, so it is offered.
                await update(host);
                const error = host.window.locator('.error-display');
                await expect(error).toContainText('cutoff');
                await host.window
                    .getByRole('button', { name: 'Update with those edits' })
                    .click();
                await expect(error).toHaveCount(0);
                await expect.poll(() => played(host)).toContain('$lpf');
                await expect(
                    host.window.locator('.cdr.shoreline-dirty-span--self'),
                ).toHaveCount(0);

                // What Guest typed is still there, and is theirs once it reads.
                expect(await textOf(host)).toContain('gain: 1  2 }');
                await guest.window.keyboard.type('*3*');
                const marks = ({ window }: Instance, whose: string) =>
                    window.locator(`.cdr.shoreline-dirty-span--${whose}`);
                await expect(marks(host, 'other')).toHaveCount(1);

                // Formatting lays out Guest's edit too, and leaves it theirs.
                const formatted = [
                    /gain: 1 \* 3 \* 2/,
                    /hat: \$noise\(.pink.\)\.track\(\{ gain: 1 \}\)/,
                ];
                const isFormatted = async (peer: Instance) => {
                    const text = await textOf(peer);
                    return formatted.map((code) => code.test(text));
                };
                await caretAtEndOfLine(host.window, 'hat:');
                for (const [key, is] of [
                    ['Shift+Alt+KeyF', true],
                    ['ControlOrMeta+z', false],
                ] as const) {
                    await host.window.keyboard.press(key);
                    await expect
                        .poll(() => isFormatted(guest))
                        .toEqual([is, is]);
                    await expect(marks(guest, 'self')).toHaveCount(1);
                    await expect(marks(host, 'other')).toHaveCount(1);
                    await expect(marks(host, 'self')).toHaveCount(0);
                    await expect(marks(guest, 'other')).toHaveCount(0);
                }
            } finally {
                await Promise.all([host.close(), guest.close()]);
                for (const ws of workspaces) {
                    fs.rmSync(ws, { force: true, recursive: true });
                }
            }
        },
    );

    base(
        'options that two performers write in one object are each their own',
        async () => {
            const workspaces = ['host', 'guest'].map((tag) =>
                fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
            );
            fs.writeFileSync(
                path.join(workspaces[0], 'song.sl'),
                "lead: $saw('c3')\nhat: $noise('pink')\n",
                'utf8',
            );
            const [host, guest] = await Promise.all([
                launchInstance('host', workspaces[0]),
                launchInstance('guest', workspaces[1]),
            ]);
            const both = [host, guest];
            const expectText = async (text: string) => {
                for (const { window } of both) {
                    await expect
                        .poll(() =>
                            window.evaluate(() =>
                                window.__TEST_API__!.getEditorValue(),
                            ),
                        )
                        .toContain(text);
                }
            };
            const expectMarks = async (
                peer: Instance,
                marks: { other: number; self: number },
            ) => {
                for (const [whose, count] of Object.entries(marks)) {
                    await expect(
                        peer.window.locator(
                            `.cdr.shoreline-dirty-span--${whose}`,
                        ),
                    ).toHaveCount(count);
                }
            };
            const update = ({ window }: Instance) =>
                window.evaluate(() => window.__TEST_API__!.executePatch());
            const played = ({ window }: Instance) =>
                window.evaluate(() =>
                    JSON.stringify(window.__TEST_API__!.getLastPatchResult()),
                );
            try {
                await connect(host, guest);
                await update(host);

                // Host gives the module options, and Guest adds one to them.
                await caretAtEndOfLine(host.window, "lead: $saw('c3'");
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.type(', { fm: 0.1 ', { delay: 10 });
                await expectText("$saw('c3', { fm: 0.1 })");
                await caretAtEndOfLine(guest.window, "lead: $saw('c3'");
                for (let i = 0; i < ' })'.length; i += 1) {
                    await guest.window.keyboard.press('ArrowLeft');
                }
                await guest.window.keyboard.type(', sync: 0', { delay: 10 });
                await expectText("$saw('c3', { fm: 0.1, sync: 0 })");
                await expectMarks(host, { other: 1, self: 1 });
                await expectMarks(guest, { other: 1, self: 1 });

                // What Host added goes, less the braces around Guest's option.
                await host.window.keyboard.press('ControlOrMeta+z');
                await expectText("$saw('c3', { sync: 0 })");
                await host.window.keyboard.press('ControlOrMeta+Shift+z');
                await expectText("$saw('c3', { fm: 0.1, sync: 0 })");

                // Each plays their own.
                await update(guest);
                await expect.poll(() => played(guest)).toContain('"sync"');
                expect(await played(guest)).not.toContain('"fm"');
                await expectMarks(guest, { other: 1, self: 0 });
                await expectMarks(host, { other: 0, self: 1 });
                await update(host);
                await expect.poll(() => played(host)).toContain('"fm"');
                for (const peer of both) {
                    await expectMarks(peer, { other: 0, self: 0 });
                }
            } finally {
                await Promise.all([host.close(), guest.close()]);
                for (const ws of workspaces) {
                    fs.rmSync(ws, { force: true, recursive: true });
                }
            }
        },
    );

    base(
        "cancelling a queued update takes back only the canceller's own",
        async () => {
            const workspaces = ['host', 'guest'].map((tag) =>
                fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
            );
            // At 40 BPM a bar lasts 6 s, long enough to queue and cancel in.
            fs.writeFileSync(
                path.join(workspaces[0], 'song.sl'),
                "$setTempo(40)\nbass: $saw('c2')\n",
            );
            const [host, guest] = await Promise.all([
                launchInstance('host', workspaces[0]),
                launchInstance('guest', workspaces[1]),
            ]);
            const tracks = ({ window }: Instance) =>
                window.evaluate(() =>
                    window
                        .__TEST_API__!.getVuOutputs()
                        .map((o) => o.key)
                        .filter((key) => ['bass', 'hat', 'pad'].includes(key))
                        .sort(),
                );
            const text = ({ window }: Instance) =>
                window.evaluate(() => window.__TEST_API__!.getEditorValue());
            /** Adds a track in `peer`'s editor and queues it for the next bar. */
            const queueTrack = async (peer: Instance, line: string) => {
                const others = peer === host ? guest : host;
                await peer.window.locator('.view-line').first().click();
                await peer.window.keyboard.press(
                    process.platform === 'darwin'
                        ? 'Meta+ArrowDown'
                        : 'Control+End',
                );
                await peer.window.keyboard.insertText(`${line}\n`);
                await expect.poll(() => text(others)).toContain(line);
                await peer.window
                    .getByRole('button', { name: /update/i })
                    .first()
                    .click();
            };
            const lastUpdate = ({ window }: Instance) =>
                window.evaluate(async () => {
                    const t =
                        await window.electronAPI.synthesizer.getTransportState();
                    return {
                        applied: t.lastAppliedUpdateId,
                        cancelled: t.lastCancelledUpdateId,
                        queued: t.hasQueuedUpdate,
                    };
                });
            /** Leaves most of a bar to queue and cancel in. */
            const nextBarStart = () =>
                expect
                    .poll(
                        () =>
                            host.window.evaluate(async () => {
                                const { synthesizer } = window.electronAPI;
                                return (await synthesizer.getTransportState())
                                    .barPhase;
                            }),
                        { intervals: [50], timeout: 15_000 },
                    )
                    .toBeLessThan(0.15);
            const queued = async (peer: Instance) =>
                (await lastUpdate(peer)).queued;
            try {
                await connect(host, guest);
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                for (const peer of [host, guest]) {
                    await expect
                        .poll(() => tracks(peer), { timeout: 30_000 })
                        .toEqual(['bass']);
                }

                await nextBarStart();
                await queueTrack(guest, "pad: $sine('e3')");
                for (const peer of [host, guest]) {
                    await expect.poll(() => queued(peer)).toBe(true);
                }
                // The Host's own cancel leaves the Guest's update queued.
                await host.window.keyboard.press('Control+\\');
                await expect(
                    host.window.getByText('You can only cancel your own'),
                ).toBeVisible();
                expect(await queued(guest)).toBe(true);

                await guest.window.keyboard.press('Control+\\');
                for (const peer of [host, guest]) {
                    await expect.poll(() => queued(peer)).toBe(false);
                    expect(await tracks(peer)).toEqual(['bass']);
                }

                // Both queue one; taking the Guest's back leaves the Host's.
                await nextBarStart();
                await guest.window
                    .getByRole('button', { name: /update/i })
                    .first()
                    .click();
                await expect.poll(() => queued(host)).toBe(true);
                await queueTrack(host, "hat: $sine('e5')");
                await expect.poll(() => queued(guest)).toBe(true);
                await guest.window.keyboard.press('Control+\\');
                for (const peer of [host, guest]) {
                    await expect
                        .poll(() => tracks(peer), { timeout: 15_000 })
                        .toEqual(['bass', 'hat']);
                }
                expect(await text(host)).toContain('pad:');
            } finally {
                await Promise.all([host.close(), guest.close()]);
                for (const ws of workspaces) {
                    fs.rmSync(ws, { force: true, recursive: true });
                }
            }
        },
    );
});
