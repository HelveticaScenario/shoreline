/**
 * E2E tests for what the language server shows while a patch is typed:
 * squiggles and completion.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';
import {
    languageServerPid,
    patchText,
    runPatch,
    setPatch,
    trigger,
} from '../patchEditor';

const ROW = '.suggest-widget.visible .monaco-list-row';

/** The names the open completion list offers, once `name` is one. */
async function offered(
    window: Page,
    name: string,
    timeout = 20_000,
): Promise<string[]> {
    const labels = window.locator(`${ROW} .label-name`);
    await expect(
        labels.filter({ hasText: new RegExp(`^${RegExp.escape(name)}$`) }),
    ).toHaveCount(1, { timeout });
    return labels.allInnerTexts();
}

/** Accepts `name` from the open completion list. */
async function accept(window: Page, name: string): Promise<void> {
    const rows = window.locator(ROW);
    const label = window
        .locator('.label-name')
        .filter({ hasText: new RegExp(`^${RegExp.escape(name)}$`) });
    await rows.filter({ has: label }).first().click();
}

test.describe('typing a patch', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
    });

    for (const [what, text] of [
        ['an export to finish', 'export type '],
        ['a modifier to finish', "lead: $saw('c3')\nexport abstract"],
        ['an export in a namespace', 'namespace N {\n  export type \n}'],
        ['a misplaced decorator', '@dec class D { @dec ; }'],
        ['deep brackets', `const x = ${'('.repeat(1500)}1${')'.repeat(1500)}`],
        ['very deep brackets', `const x = ${'['.repeat(20_000)}`],
    ]) {
        test(`the editor stays and marks ${what}`, async ({ window }) => {
            await setPatch(window, `${text}|`);
            await expect(
                window.locator('.monaco-editor .squiggly-error').first(),
            ).toBeVisible({ timeout: 20_000 });
            await expect(window.getByText('Renderer crashed')).toHaveCount(0);
            const errors = await runPatch(window);
            expect(errors[0]).toMatch(/\(line \d+\)/);

            await setPatch(window, `lead: $saw('c3')|`);
            expect(await runPatch(window)).toEqual([]);
        });
    }

    test('the editor is see-through', async ({ window }) => {
        const backgrounds = await window.evaluate(() =>
            [
                '.monaco-editor',
                '.monaco-editor-background',
                '.monaco-editor .margin',
            ].map(
                (selector) =>
                    getComputedStyle(
                        document.querySelector(`.editor-panel ${selector}`) ??
                            document.querySelector(selector)!,
                    ).backgroundColor,
            ),
        );
        expect(backgrounds).toEqual(Array(3).fill('rgba(0, 0, 0, 0)'));
    });

    test('a mistake is underlined until it is fixed', async ({ window }) => {
        const squiggles = window.locator('.monaco-editor .squiggly-error');
        await setPatch(window, '|');
        await window.keyboard.type("lead: $saw('c3').nope()");
        await expect(squiggles.first()).toBeVisible({ timeout: 20_000 });
        for (let i = 0; i < '.nope()'.length; i++) {
            await window.keyboard.press('Backspace');
        }
        await expect(squiggles).toHaveCount(0, { timeout: 20_000 });
        expect(await patchText(window)).toBe("lead: $saw('c3')");
    });

    test('completes a module and a chained one', async ({ window }) => {
        await setPatch(window, '|');
        await window.keyboard.type('lead: $sa');
        await offered(window, '$saw');
        await accept(window, '$saw');
        await window.keyboard.type("('c3').lp");
        await offered(window, 'lpf');
        await accept(window, 'lpf');
        expect(await patchText(window)).toBe("lead: $saw('c3').lpf");
    });

    test('`$` after a track name offers the groups', async ({ window }) => {
        await setPatch(window, 'drums: $group()\n|');
        await window.keyboard.type('bass$');
        expect(await offered(window, 'drums')).not.toContain('bass');
        await accept(window, 'drums');
        expect(await patchText(window)).toBe('drums: $group()\nbass$drums');
    });

    test('a path takes the place of the whole string', async ({ window }) => {
        const root = await window.evaluate(
            async () =>
                (await window.electronAPI.filesystem.getWorkspace())!.path,
        );
        fs.mkdirSync(path.join(root, 'wavs'));
        // The smallest file that reads as a WAV.
        const wav = Buffer.alloc(46);
        wav.write('RIFF', 0);
        wav.writeUInt32LE(38, 4);
        wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(48_000, 24);
        wav.writeUInt32LE(96_000, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write('data', 36);
        wav.writeUInt32LE(2, 40);
        fs.writeFileSync(path.join(root, 'wavs', "it's.wav"), wav);

        await setPatch(window, "hit: $sampler('/w|avs/old.wav', $pulse(1))");
        await expect(async () => {
            await window.keyboard.press('Escape');
            await trigger(window, 'editor.action.triggerSuggest');
            await offered(window, "/wavs/it's.wav", 2_500);
        }).toPass({ timeout: 40_000 });
        await accept(window, "/wavs/it's.wav");
        const text = await patchText(window);
        expect(text).toBe('hit: $sampler("/wavs/it\'s.wav", $pulse(1))');
        // The cursor is past the closing quote, ready for the next argument.
        expect(
            await window.evaluate(() => window.__TEST_API__!.getCursorOffset()),
        ).toBe(text.indexOf(', $pulse'));
    });

    test('`:` after device offers the MIDI inputs', async ({
        electronApp,
        window,
    }) => {
        // The inputs are whatever is plugged in, so the next server is sent
        // two of its own once it is up.
        const first = await electronApp.evaluate(
            async ({ app, utilityProcess }) => {
                const fork = utilityProcess.fork.bind(utilityProcess);
                utilityProcess.fork = (...args: Parameters<typeof fork>) => {
                    const child = fork(...args);
                    const post = child.postMessage.bind(child);
                    child.postMessage = (message, ports) =>
                        post(
                            message?.type === 'midiInputsChanged'
                                ? { ...message, inputs: ['Keys', "Bob's Pads"] }
                                : message,
                            ports,
                        );
                    return child;
                };
                const { pid } = app
                    .getAppMetrics()
                    .find(({ name }) => name === 'shoreline-lsp')!;
                process.kill(pid, 'SIGKILL');
                return pid;
            },
        );
        await expect
            .poll(() => languageServerPid(electronApp), { timeout: 20_000 })
            .not.toBe(first);

        await expect(async () => {
            await setPatch(window, 'const keys = $midiCV({ device| })');
            await window.keyboard.press('Escape');
            await window.keyboard.type(':');
            await expect(
                window.locator(`${ROW} .label-name`).first(),
            ).toHaveText('Keys', { timeout: 3_000 });
        }).toPass({ timeout: 30_000 });
        expect(await offered(window, "Bob's Pads")).toEqual([
            'Keys',
            "Bob's Pads",
        ]);
        await accept(window, "Bob's Pads");
        expect(await patchText(window)).toBe(
            "const keys = $midiCV({ device:`Bob's Pads` })",
        );
    });
});
