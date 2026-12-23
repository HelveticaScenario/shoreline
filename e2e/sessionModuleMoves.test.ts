/**
 * Two apps in a session, where one performer moves modules with a real mouse
 * and keyboard while the other has a change of theirs in the moved module.
 * `src/main/session/__tests__/moduleMoves.test.ts` checks the same moves
 * against more kinds of edits.
 */

import { test as base, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { connect, launchInstance } from './sessionApps';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const editorText = (window: Page) =>
    window.evaluate(() => window.__TEST_API__!.getEditorValue());

/** The offsets of the first `text` from the track `track` on. */
async function find(window: Page, track: string, text: string) {
    const source = await editorText(window);
    const start = source.indexOf(text, source.indexOf(`${track}: `));
    expect(start, `${text} in ${track}`).toBeGreaterThan(-1);
    return { end: start + text.length, start };
}

/** Where the caret at `offset` is on screen. */
function pointAt(window: Page, offset: number) {
    return window.evaluate((at) => {
        const editor = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
        const position = editor.getModel()!.getPositionAt(at);
        const { height, left, top } =
            editor.getScrolledVisiblePosition(position)!;
        const box = editor.getDomNode()!.getBoundingClientRect();
        return { x: box.left + left + 1, y: box.top + top + height / 2 };
    }, offset);
}

async function clickAt(window: Page, offset: number): Promise<void> {
    const { x, y } = await pointAt(window, offset);
    await window.mouse.click(x, y);
}

/** Drags the mouse between two offsets, over text or a selection. */
async function drag(window: Page, from: number, to: number): Promise<void> {
    // A press soon after the last click would count as a double click, and
    // the editor's hints shift the code when they show.
    await window.waitForTimeout(500);
    const [a, b] = [await pointAt(window, from), await pointAt(window, to)];
    await window.mouse.move(a.x, a.y);
    await window.mouse.down();
    await window.waitForTimeout(100);
    await window.mouse.move(b.x, b.y, { steps: 10 });
    await window.waitForTimeout(100);
    // A drop lands where the mouse last moved.
    await window.mouse.move(b.x + 1, b.y);
    await window.waitForTimeout(100);
    await window.mouse.up();
}

async function select(window: Page, track: string, text: string) {
    const { end, start } = await find(window, track, text);
    // A press on text that is already selected would drag it.
    await clickAt(window, end);
    await drag(window, start, end);
}

/** Moves `module` past the one after it, to the end of the track. */
const MOVES: Record<
    string,
    (window: Page, track: string, module: string) => Promise<void>
> = {
    altDown: async (window, track, module) => {
        await clickAt(window, (await find(window, track, module)).end);
        await window.keyboard.press('Alt+ArrowDown');
    },
    copied: async (window, track, module) => {
        await select(window, track, module);
        await window.keyboard.press(`${mod}+c`);
        await window.keyboard.press('End');
        await window.keyboard.press(`${mod}+v`);
        await expect
            .poll(() => editorText(window))
            .toContain(`${module}.amp(3)${module}`);
        await select(window, track, module);
        await window.keyboard.press('Delete');
    },
    cutPasted: async (window, track, module) => {
        await select(window, track, module);
        await window.keyboard.press(`${mod}+x`);
        await window.keyboard.press('End');
        await window.keyboard.press(`${mod}+v`);
    },
    dragged: async (window, track, module) => {
        await select(window, track, module);
        const { start } = await find(window, track, module);
        const { end } = await find(window, track, '.amp(3)');
        await drag(window, start + 3, end);
    },
    retyped: async (window, track, module) => {
        await clickAt(window, (await find(window, track, module)).end);
        for (let i = 0; i < module.length; i++) {
            await window.keyboard.press('Backspace');
        }
        await window.keyboard.press('End');
        await window.keyboard.type(module, { delay: 20 });
        await window.keyboard.press('Escape');
    },
};

const tracks = Object.keys(MOVES);

/** The patch with each track's cutoff and whether its filter is moved. */
function patch(cutoff: number, isMoved: boolean): string {
    return tracks
        .map((track) => {
            const modules = [`.lpf(${cutoff})`, '.amp(3)'];
            if (isMoved) {
                modules.reverse();
            }
            return track === 'altDown'
                ? `${track}: $saw('c2')\n    ${modules.join('\n    ')}\n`
                : `${track}: $saw('c2')${modules.join('')}\n`;
        })
        .join('');
}

/** What plays for each track: its cutoff, and which module its amp takes. */
function playing(window: Page) {
    return window.evaluate((names) => {
        const { modules } =
            window.__TEST_API__!.getLastPatchResult().appliedPatch;
        const paramsOf = (track: string, type: string) =>
            modules.find((m: { id: string }) => m.id === `${track}/${type}-1`)
                ?.params;
        return names.map((track) => ({
            ampPlays: paramsOf(track, '$amp')
                ?.input[0].module.split('/')[1]
                .replace('-1', ''),
            cutoff: paramsOf(track, '$lpf')?.cutoff,
        }));
    }, tracks);
}

base(
    'a performer who moves modules leaves the changes in them to who made them',
    async () => {
        base.setTimeout(100_000);
        const workspaces = ['ben', 'ana'].map((tag) =>
            fs.mkdtempSync(path.join(os.tmpdir(), `modular-moves-${tag}-ws-`)),
        );
        fs.writeFileSync(
            path.join(workspaces[0], 'song.sl'),
            patch(800, false),
        );
        const [ben, ana] = await Promise.all([
            launchInstance('ben', workspaces[0]),
            launchInstance('ana', workspaces[1]),
        ]);
        const both = [ben.window, ana.window];
        const update = (window: Page) => window.keyboard.press(`${mod}+Enter`);
        const settlesOn = async (text: string) => {
            for (const window of both) {
                await expect.poll(() => editorText(window)).toBe(text);
            }
        };
        try {
            await connect(ben, ana);
            await clickAt(ben.window, 0);
            await update(ben.window);
            await expect
                .poll(
                    () =>
                        ana.window.evaluate(() =>
                            window.__TEST_API__!.isClockRunning(),
                        ),
                    { timeout: 30_000 },
                )
                .toBe(true);

            for (const track of tracks) {
                const { start } = await find(ana.window, track, '800');
                await clickAt(ana.window, start + 1);
                await ana.window.keyboard.press('Backspace');
                await ana.window.keyboard.type('4');
            }
            // Ana's name shows above their caret, over the code Ben will click.
            await ana.window.keyboard.press(`${mod}+End`);
            await settlesOn(patch(400, false));

            for (const track of tracks) {
                await MOVES[track](ben.window, track, '.lpf(400)');
                await expect
                    .poll(() => editorText(ben.window))
                    .toMatch(
                        new RegExp(
                            `${track}: .*\\s*\\.amp\\(3\\)\\s*\\.lpf\\(400\\)\\n`,
                        ),
                    );
            }
            await settlesOn(patch(400, true));

            // Ana's update plays every cutoff, and no move.
            await update(ana.window);
            for (const window of both) {
                await expect
                    .poll(() => playing(window), { timeout: 10_000 })
                    .toEqual(
                        tracks.map(() => ({ ampPlays: '$lpf', cutoff: 400 })),
                    );
            }

            // Ben's then plays the moves.
            await update(ben.window);
            for (const window of both) {
                await expect
                    .poll(() => playing(window), { timeout: 10_000 })
                    .toEqual(
                        tracks.map(() => ({ ampPlays: '$saw', cutoff: 400 })),
                    );
                await expect(
                    window.locator('.shoreline-dirty-span'),
                ).toHaveCount(0);
            }
        } finally {
            await Promise.all([ben.close(), ana.close()]);
            for (const workspace of workspaces) {
                fs.rmSync(workspace, { force: true, recursive: true });
            }
        }
    },
);
