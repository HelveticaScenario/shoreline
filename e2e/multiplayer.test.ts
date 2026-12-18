/**
 * Live 2-instance Electron E2E test for multiplayer sessions:
 * launches two isolated Shoreline apps (Host + Guest) in the background,
 * connects them over real Hyperswarm, and interactively verifies:
 *  1. Asset pre-sync barrier from stopped with multiple WAV files (36 MB).
 *  2. Cmd+O / Open Workspace cancellation keeps the session connected.
 *  3. Guest slider drag released outside the input still commits to Host.
 *  4. Auto-claim on edit of unclaimed track, Guest manual takeover, scoped apply,
 *     and auto-release of claims on commit.
 *  5. "Focus My Tracks" folds the exact unowned multiline track lines and unfolds cleanly.
 *  6. Collaborative Undo/Redo (Cmd+Z / Cmd+Shift+Z) across interleaved peer edits.
 *  7. Live dirty-state, direct breakage, and transient upstream breakage decorations.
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

/** Clicks the Monaco view-line containing `lineText`, moves to line end, and types `insertion`. */
async function typeAtEndOfLine(
    window: Page,
    lineText: string,
    insertion: string,
): Promise<void> {
    const line = window
        .locator('.monaco-editor .view-line')
        .filter({ hasText: lineText })
        .first();
    await expect(line).toBeVisible({ timeout: 5_000 });
    await line.click();
    await window.keyboard.press('End');
    await window.keyboard.type(insertion, { delay: 10 });
}

base.describe('Multiplayer 2-instance E2E', () => {
    base.setTimeout(120_000);

    base(
        'verifies asset sync, Cmd+O cancel, guest slider, claims & auto-release, folding, undo/redo, and buffer visuals',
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
                await host.window.getByText('song.sl').first().click();
                await expect(
                    host.window.locator('.monaco-editor').first(),
                ).toBeVisible();

                await host.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
                await host.window
                    .getByRole('button', { name: 'Start Hosting' })
                    .click();

                const roomCodeBtn = host.window.getByRole('button', {
                    name: /^Copy room code /,
                });
                await expect(roomCodeBtn).toBeVisible({ timeout: 20_000 });
                const roomCode = (await roomCodeBtn.innerText()).trim();

                await guest.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
                await guest.window.getByRole('tab', { name: 'Join' }).click();
                await guest.window
                    .locator('input[placeholder*="reef-tide"]')
                    .fill(roomCode);
                await guest.window
                    .getByRole('button', { name: 'Join Session' })
                    .click();

                const admitBtn = host.window.getByRole('button', {
                    name: 'Admit',
                });
                await expect(admitBtn).toBeVisible({ timeout: 25_000 });
                await admitBtn.click();

                await expect(
                    guest.window.getByRole('button', { name: 'Leave Session' }),
                ).toBeVisible({ timeout: 25_000 });

                // Guest automatically receives Host's shared open `song.sl` editor on join!
                await expect(
                    guest.window.locator('.monaco-editor').first(),
                ).toBeVisible({ timeout: 10_000 });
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
                // Mid-drag (before release): Guest's own editor updates LIVE, while Host's stays at 1200!
                await expect
                    .poll(
                        () =>
                            guest.window.evaluate(() =>
                                window.__TEST_API__!.getEditorValue(),
                            ),
                        { timeout: 5_000 },
                    )
                    .not.toContain('$slider("cutoff", 1200,');
                await host.window.waitForTimeout(250);
                expect(
                    await host.window.evaluate(() =>
                        window.__TEST_API__!.getEditorValue(),
                    ),
                ).toContain('$slider("cutoff", 1200,');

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
                const leadGainLineHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.track({ gain: 3.5 })' })
                    .first();
                await expect(leadGainLineHost).toBeVisible({ timeout: 5_000 });
                await leadGainLineHost.click();
                await host.window.keyboard.press('End');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.type('4.2', { delay: 10 });

                // Host sees self dirty outline on `4.2`; Guest sees other-peer dirty outline!
                await expect(
                    host.window.locator('.shoreline-dirty-span--self').first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window
                        .locator('.shoreline-dirty-span--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest switches to Session panel and manually takes over `lead`!
                await guest.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
                const leadRowGuest = guest.window
                    .locator('.session-track-row')
                    .filter({
                        has: guest.window.locator('.session-track-name', {
                            hasText: /^lead$/,
                        }),
                    });
                await expect(
                    leadRowGuest.getByRole('button', { name: 'Take' }),
                ).toBeVisible({ timeout: 10_000 });
                await leadRowGuest
                    .getByRole('button', { name: 'Take' })
                    .click();
                await expect(
                    leadRowGuest.getByRole('button', { name: 'Release' }),
                ).toBeVisible({ timeout: 10_000 });

                // Host claims `kick` manually, then toggles "Focus My Tracks"
                const kickRowHost = host.window
                    .locator('.session-track-row')
                    .filter({
                        has: host.window.locator('.session-track-name', {
                            hasText: /^kick$/,
                        }),
                    });
                await kickRowHost
                    .getByRole('button', { name: 'Claim' })
                    .click();
                await expect(
                    kickRowHost.getByRole('button', { name: 'Release' }),
                ).toBeVisible({ timeout: 10_000 });

                const linesBeforeFold = await host.window
                    .locator('.monaco-editor .view-line')
                    .count();
                await host.window
                    .getByRole('button', { name: 'Focus My Tracks' })
                    .click();
                await expect(
                    host.window.getByRole('button', {
                        name: 'Showing My Tracks',
                    }),
                ).toBeVisible();
                // Unowned multiline tracks `alan:` (2 lines) + `lead:` (3 lines) should fold to 1 line each
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.monaco-editor .view-line')
                                .count(),
                        { timeout: 5_000 },
                    )
                    .toBeLessThan(linesBeforeFold);
                await expect(
                    host.window
                        .locator('.monaco-editor .view-lines')
                        .getByText('.amp($slider'),
                ).toBeVisible();
                await expect(
                    host.window
                        .locator('.monaco-editor .view-lines')
                        .getByText('.lpf($slider'),
                ).toHaveCount(0);

                // Unfold cleanly when toggling off Focus My Tracks
                await host.window
                    .getByRole('button', { name: 'Showing My Tracks' })
                    .click();
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.monaco-editor .view-line')
                                .count(),
                        { timeout: 5_000 },
                    )
                    .toBe(linesBeforeFold);
                await expect(
                    host.window
                        .locator('.monaco-editor .view-lines')
                        .getByText('.lpf($slider'),
                ).toBeVisible();

                // Guest presses Cmd+Enter to apply `lead:` -> `track:lead` should AUTO-RELEASE!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect(
                    leadRowGuest.getByRole('button', { name: 'Claim' }),
                ).toBeVisible({ timeout: 10_000 });
                // Host's `kick` claim should STILL be held (untouched by Guest's scoped apply)!
                await expect(
                    kickRowHost.getByRole('button', { name: 'Release' }),
                ).toBeVisible();
                // Host applies `kick` -> `kick` auto-releases too!
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect(
                    kickRowHost.getByRole('button', { name: 'Claim' }),
                ).toBeVisible({ timeout: 10_000 });

                // ── 5. Granular multi-peer edits on the SAME track (`kick:`), revert auto-unclaim, last-editor-wins, & selective apply ──
                // Host edits `kick`'s inline pattern (`x ~ x ~` -> `x ~ x x`)
                const kickPatLineHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'kick: $sampler(kickWav,' })
                    .first();
                await kickPatLineHost.click();
                await host.window.keyboard.press('End');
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
                const kickGainLineGuest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.track({ gain: 4 })' })
                    .first();
                await kickGainLineGuest.click();
                await guest.window.keyboard.press('End');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('2.5', { delay: 10 });

                const kickLineGuest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'kick: $sampler(kickWav,' })
                    .first();
                await kickLineGuest.click();
                await guest.window.keyboard.press('Home');
                await guest.window.keyboard.type('_', { delay: 10 });

                // Both peers see BOTH self-owned AND other-owned dirty outlines inside `kick:` simultaneously!
                await expect(
                    host.window.locator('.shoreline-dirty-span--self').first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    host.window.locator('.shoreline-dirty-span--other').first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest reverts `gain: 2.5` BACK to `4` -> Guest's `gain` facet auto-releases!
                const kickGainRevertGuest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.track({ gain: 2.5 })' })
                    .first();
                await kickGainRevertGuest.click();
                await guest.window.keyboard.press('End');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('4', { delay: 10 });
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.session-facet-name', {
                                    hasText: /^gain$/,
                                })
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // Guest re-edits `gain: 4` -> `gain: 2.5`, then Host edits `_kick:` -> `S_kick:` (last editor wins on `state`!)
                await kickGainLineGuest.click();
                await guest.window.keyboard.press('End');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('ArrowLeft');
                await guest.window.keyboard.press('Backspace');
                await guest.window.keyboard.type('2.5', { delay: 10 });
                await expect(
                    guest.window
                        .locator('.session-facet-name', { hasText: /^gain$/ })
                        .first(),
                ).toBeVisible({ timeout: 10_000 });

                const mutedKickHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '_kick: $sampler(kickWav,' })
                    .first();
                await mutedKickHost.click();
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
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                // Guest's `gain: 2.5` MUST still show as dirty & owned by Guest!
                await expect(
                    host.window.locator('.shoreline-dirty-span--other').first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window.locator('.shoreline-dirty-span--self').first(),
                ).toBeVisible({ timeout: 10_000 });

                // Guest presses Cmd+Enter -> Guest's `gain: 2.5` applies cleanly & all dirty highlights clear!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 5b. Concurrent edits on `keys: $enosc(..., { crossFm:2, fold:8 }).reverb(2)` ──
                // Includes interleaved mid-syntax-error edit (`crossFm:,` broken by Host while Guest edits `.reverb(2)` -> `.reverb(4)`).
                const crossFmLineHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'crossFm:2,' })
                    .first();
                await crossFmLineHost.click();
                await host.window.keyboard.press('End');
                await host.window.keyboard.press('ArrowLeft');
                await host.window.keyboard.press('Backspace');
                // Wait for broken `crossFm:,` to reach Guest so Guest genuinely edits mid-syntax-error!
                await expect
                    .poll(() =>
                        guest.window.evaluate(() =>
                            window.__TEST_API__!.getEditorValue(),
                        ),
                    )
                    .toContain('crossFm:,');

                // While `keys:` is syntax-broken, Guest changes `.reverb(2)` -> Backspace -> `4`!
                const reverbLineGuest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.reverb(2)' })
                    .first();
                await expect(reverbLineGuest).toBeVisible({ timeout: 5_000 });
                await reverbLineGuest.click();
                await guest.window.keyboard.press('End');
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

                // Host now finishes typing `3` in `crossFm:3,` (syntax restored!)
                const brokenCrossFmHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'crossFm:,' })
                    .first();
                await brokenCrossFmHost.click();
                await host.window.keyboard.press('End');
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
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Sidebar facet list on Host MUST show `crossFm` -> You and `reverb.0` -> Guest!
                const crossFmFacetHost = host.window
                    .locator('.session-facet-row', { hasText: 'crossFm' })
                    .first();
                const reverbFacetHost = host.window
                    .locator('.session-facet-row', { hasText: 'reverb.0' })
                    .first();
                await expect(crossFmFacetHost).toContainText('You');
                await expect(reverbFacetHost).not.toContainText('You');

                // Host applies ONLY `crossFm:3` -> Host's dirty span clears while Guest's `.reverb(4)` stays dirty & owned by Guest!
                await host.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            guest.window
                                .locator('.shoreline-dirty-span--self')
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
                                .locator('.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 5c. Structural module add/remove on `keys:` alongside concurrent param edit ──
                // Host changes `fold:8` -> `fold:5` while Guest appends `.lpf(800)` to `.reverb(4)`!
                const foldLineHost = host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'fold:8' })
                    .first();
                await foldLineHost.click();
                await host.window.keyboard.press('End');
                await host.window.keyboard.press('Backspace');
                await host.window.keyboard.type('5', { delay: 10 });

                const reverb4Guest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.reverb(4)' })
                    .first();
                await reverb4Guest.click();
                await guest.window.keyboard.press('End');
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
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span--other')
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
                                .locator('.shoreline-dirty-span--self')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span--other')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(1);

                // Guest applies `.lpf(800)`, then deletes `.lpf(800)` -> removal chip `−lpf` appears!
                await guest.window.evaluate(() =>
                    window.__TEST_API__!.executePatch(),
                );
                await expect
                    .poll(
                        () =>
                            host.window
                                .locator('.shoreline-dirty-span')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                const lpfLineGuest = guest.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: '.reverb(4).lpf(800)' })
                    .first();
                await lpfLineGuest.click();
                await guest.window.keyboard.press('End');
                for (let i = 0; i < '.lpf(800)'.length; i++) {
                    await guest.window.keyboard.press('Backspace');
                }
                await expect(
                    host.window
                        .locator('.shoreline-dirty-removed--other')
                        .first(),
                ).toBeVisible({ timeout: 10_000 });
                await expect(
                    guest.window
                        .locator('.shoreline-dirty-removed--self')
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
                                .locator('.shoreline-dirty-removed')
                                .count(),
                        { timeout: 10_000 },
                    )
                    .toBe(0);

                // ── 6. Collaborative Undo / Redo across interleaved peer edits ──
                // Scroll both editors back to top before testing lines near the top of `song.sl`.
                await host.window.keyboard.press('PageUp');
                await guest.window.keyboard.press('PageUp');
                // Host types a unique marker at end of `lead:` header line
                await typeAtEndOfLine(
                    host.window,
                    'lead: $saw(melody._cv)',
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
                await host.window
                    .locator('.monaco-editor .view-line')
                    .filter({ hasText: 'lead: $saw(melody._cv)' })
                    .first()
                    .click();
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

                // ── 7. Live direct breakage + transient upstream breakage visuals ──
                await typeAtEndOfLine(
                    host.window,
                    'const scale = "c3(min)"',
                    ' + (',
                );
                await expect(
                    host.window
                        .locator('.shoreline-slot-status-broken')
                        .first(),
                ).toBeVisible({ timeout: 5_000 });
                await expect(
                    host.window
                        .locator('.shoreline-slot-status-transient')
                        .first(),
                ).toBeVisible({ timeout: 5_000 });
                await expect(
                    host.window
                        .locator('.shoreline-slot-transient-badge')
                        .first(),
                ).toBeVisible({ timeout: 5_000 });

                // ── 8. Shared untitled buffers & synchronized open/close editors ──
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

                // Guest closes `Untitled-1` (dismiss unsaved dialog with "Don't Save") -> closes on Host too!
                await guest.app.evaluate(({ dialog }) => {
                    dialog.showMessageBox = async () => ({
                        checkboxChecked: false,
                        response: 1,
                    });
                });
                await host.window
                    .getByRole('button', { name: 'Explorer' })
                    .click();
                await guestUntitledItem.locator('.close-button').click();
                await expect(guestUntitledItem).toHaveCount(0, {
                    timeout: 10_000,
                });
                await expect(
                    host.window.locator('.buffer-item', {
                        hasText: /untitled-1/i,
                    }),
                ).toHaveCount(0, { timeout: 10_000 });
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
});
