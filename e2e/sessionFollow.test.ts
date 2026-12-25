/**
 * Two apps in a live session: clicking a participant jumps to their cursor, and
 * following one keeps it in view across files until the user takes the editor
 * back.
 */

import { test as base, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { connect, launchInstance, type Instance } from './sessionInstances';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

base.setTimeout(120_000);

/** The file `peer` shows, its caret's line and whether `line` is in view. */
const view = ({ window }: Instance, line = 1) =>
    window.evaluate((n) => {
        const ed = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.uri.path.includes('.sl'))!;
        return {
            caret: ed.getPosition()!.lineNumber,
            file: ed.getModel()!.uri.path.match(/([^/]+)\.sl/)![1],
            sees: ed
                .getVisibleRanges()
                .some((r) => r.startLineNumber <= n && n <= r.endLineNumber),
        };
    }, line);
const openFile = async ({ window }: Instance, name: string) => {
    await window.getByRole('button', { name: 'Explorer' }).click();
    await window.getByText(name).first().click();
    await window.getByRole('button', { name: /^Session/ }).click();
};
const follow = (peer: Instance) =>
    peer.window.getByRole('button', { name: /^Follow / });
const pill = (peer: Instance) =>
    peer.window.getByRole('button', { name: /^Following / });

/** Runs `play` with a host sharing `files`, who has `song.sl` open, and a guest. */
async function inSession(
    files: Record<string, string>,
    play: (host: Instance, guest: Instance) => Promise<void>,
): Promise<void> {
    const workspaces = ['host', 'guest'].map((tag) =>
        fs.mkdtempSync(path.join(os.tmpdir(), `modular-mp-${tag}-ws-`)),
    );
    for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(workspaces[0], name), content);
    }
    const [host, guest] = await Promise.all([
        launchInstance('host', workspaces[0]),
        launchInstance('guest', workspaces[1]),
    ]);
    try {
        await connect(host, guest);
        await play(host, guest);
    } finally {
        await Promise.all([host.close(), guest.close()]);
        for (const ws of workspaces) {
            fs.rmSync(ws, { force: true, recursive: true });
        }
    }
}

const lines = (tag: string) =>
    Array.from({ length: 200 }, (_, i) => `// ${tag} ${i + 1}`).join('\n');

base('jumps to a peer and follows their cursor', async () => {
    const files = {
        'other #2.sl': lines('other'),
        'song.sl': lines('song'),
        'third.sl': lines('third'),
    };
    await inSession(files, async (host, guest) => {
        /** Click `peer`'s own text at `line`, wherever it is. */
        const clickLine = async (peer: Instance, line: number) => {
            await peer.window.evaluate((n) => {
                window.monaco.editor
                    .getEditors()
                    .find((e) => e.getModel()?.uri.path.includes('.sl'))!
                    .revealLineInCenter(n, 1);
            }, line);
            await peer.window
                .locator('.view-line')
                .filter({ hasText: new RegExp(`\\s${line}$`) })
                .first()
                .click();
            await expect.poll(async () => (await view(peer)).caret).toBe(line);
        };
        /** Scroll `peer`'s editor to its first line, with the wheel. */
        const wheelToTop = ({ window }: Instance) =>
            window
                .locator('.monaco-editor .view-lines')
                .filter({ hasText: 'song' })
                .dispatchEvent('wheel', { deltaY: -9000 });
        /** Scroll `peer`'s editor to its first line, by its scrollbar. */
        const dragToTop = async ({ window }: Instance) => {
            const bar = window
                .locator('.monaco-editor')
                .filter({ hasText: 'song' })
                .locator('.scrollbar.vertical .slider')
                .first();
            const { height, width, x, y } = (await bar.boundingBox())!;
            await window.mouse.move(x + width / 2, y + height / 2);
            await window.mouse.down();
            await window.mouse.move(x + width / 2, y - 2000, { steps: 5 });
            await window.mouse.up();
        };
        const tab = ({ window }: Instance, name: string) =>
            window.locator('.buffer-item', { hasText: name });
        const closeTab = async (peer: Instance, name: string) => {
            await peer.window.getByRole('button', { name: 'Explorer' }).click();
            await tab(peer, name).hover();
            await tab(peer, name).locator('.close-button').click();
        };
        /** Both peers go without a tab for `name`, and keep to that. */
        const expectNoTab = async (name: string) => {
            for (const peer of [host, guest]) {
                await peer.window
                    .getByRole('button', { name: 'Explorer' })
                    .click();
                await expect(tab(peer, name)).toHaveCount(0);
            }
            await host.window.waitForTimeout(500);
            for (const peer of [host, guest]) {
                await expect(tab(peer, name)).toHaveCount(0);
                await peer.window
                    .getByRole('button', { name: /^Session/ })
                    .click();
            }
        };
        const openAndCloseDialog = async ({ window }: Instance) => {
            const dialog = window.getByRole('dialog');
            await window.evaluate(() =>
                window.__TEST_API__!.openEngineHealth(),
            );
            await expect(dialog).toBeVisible();
            await window.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
        };
        const jump = (peer: Instance) =>
            peer.window.getByTitle(/^Go to .*'s cursor$/);

        // The guest knows the host's cursor without the host moving it.
        await expect(jump(guest)).toBeEnabled({ timeout: 10_000 });

        // A jump opens the peer's file and brings the caret along.
        await openFile(host, 'other #2.sl');
        await expect.poll(async () => (await view(host)).file).toBe('other #2');
        await clickLine(host, 150);
        expect((await view(guest)).file).toBe('song');
        await jump(guest).click();
        await expect
            .poll(() => view(guest, 150))
            .toEqual({ caret: 150, file: 'other #2', sees: true });
        await expect(pill(guest)).toHaveCount(0);

        // It finds a resting caret whose surrounding text someone replaced.
        await clickLine(guest, 140);
        await guest.window.evaluate(() => {
            const model = window.monaco.editor
                .getModels()
                .find((m) => m.uri.path.includes('other'))!;
            const range = new window.monaco.Range(145, 1, 155, 1);
            const text = model.getValueInRange(range).toUpperCase();
            model.pushEditOperations(null, [{ range, text }], () => null);
        });
        await expect(
            host.window.locator('.view-line', { hasText: 'OTHER' }).first(),
        ).toBeVisible();
        await expect(async () => {
            await jump(guest).click();
            expect((await view(guest)).caret).toBe(150);
        }).toPass({ timeout: 5_000 });

        // A follow scrolls and switches files, and leaves the caret alone.
        await clickLine(guest, 140);
        await openAndCloseDialog(guest);
        await follow(guest).click();
        await expect(pill(guest)).toBeVisible();
        await expect(follow(guest)).toHaveAttribute('aria-pressed', 'true');
        await clickLine(host, 10);
        await expect
            .poll(() => view(guest, 10))
            .toEqual({ caret: 140, file: 'other #2', sees: true });
        await openFile(host, 'song.sl');
        await clickLine(host, 180);
        await expect
            .poll(async () => {
                const { file, sees } = await view(guest, 180);
                return { file, sees };
            })
            .toEqual({ file: 'song', sees: true });
        await expect(pill(guest)).toBeVisible();

        // Scrolling keeps the follow; the peer's typing, and their undoing it,
        // bring the view back.
        for (const [scroll, edit] of [
            [wheelToTop, () => host.window.keyboard.type('x')],
            [dragToTop, () => host.window.keyboard.press(`${mod}+z`)],
        ] as const) {
            await scroll(guest);
            await expect
                .poll(async () => (await view(guest, 180)).sees)
                .toBe(false);
            await expect(pill(guest)).toBeVisible();
            await edit();
            await expect
                .poll(async () => (await view(guest, 180)).sees)
                .toBe(true);
            await expect(pill(guest)).toBeVisible();
        }

        // Neither an update nor a dialog that closes hands the editor back.
        await guest.window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect
            .poll(() =>
                guest.window.evaluate(() =>
                    window.__TEST_API__!.isClockRunning(),
                ),
            )
            .toBe(true);
        await guest.window.keyboard.press(`${mod}+,`);
        await expect(follow(guest)).toHaveCount(0);
        await openAndCloseDialog(guest);
        await expect(pill(guest)).toBeVisible();
        await guest.window.getByRole('button', { name: /^Session/ }).click();

        // Following each other, both editors settle where they are.
        await follow(host).click();
        await expect
            .poll(async () => (await view(host, 140)).file)
            .toBe('other #2');
        await expect.poll(async () => (await view(host, 140)).sees).toBe(true);
        await host.window.waitForTimeout(500);
        expect((await view(host)).file).toBe('other #2');
        expect((await view(guest)).file).toBe('song');
        await expect(pill(host)).toBeVisible();
        await expect(pill(guest)).toBeVisible();

        // A click in the text ends the follow, and so does typing.
        await clickLine(guest, 170);
        await expect(pill(guest)).toHaveCount(0);
        await expect
            .poll(() => view(host, 170))
            .toMatchObject({ file: 'song', sees: true });
        await follow(guest).click();
        await guest.window.evaluate(() =>
            window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.uri.path.includes('.sl'))!
                .focus(),
        );
        await guest.window.keyboard.type('y');
        await expect(pill(guest)).toHaveCount(0);

        // Closing the followed file ends the follow for whoever closes it.
        await expect(pill(host)).toBeVisible();
        await openFile(guest, 'third.sl');
        await expect.poll(async () => (await view(host)).file).toBe('third');
        await closeTab(host, 'third.sl');
        await expect(pill(host)).toHaveCount(0);
        await expectNoTab('third.sl');

        // When the peer closes it, the follow goes on without it.
        await follow(host).click();
        await openFile(guest, 'third.sl');
        await expect.poll(async () => (await view(host)).file).toBe('third');
        await closeTab(guest, 'third.sl');
        await expectNoTab('third.sl');

        // Leaving ends it for whoever was following.
        await expect(pill(host)).toBeVisible();
        await guest.window
            .getByRole('button', { name: 'Leave Session' })
            .click();
        await expect(pill(host)).toHaveCount(0);
    });
});

base('a follow outlasts a held slider and ends with an EQ press', async () => {
    const patch = (tag: string, level: number) =>
        `// ${tag}\nlead: $saw("c3").amp($slider('level', ${level}, 0, 5)).eq({ sections: [{ freq: '1000hz', gain: 0 }] })\n`;
    const files = {
        'other.sl': patch('other', 2),
        'song.sl': patch('song', 1),
    };
    const text = ({ window }: Instance, name: keyof typeof files) =>
        window.evaluate(
            (file) =>
                window.monaco.editor
                    .getModels()
                    .find((m) => m.uri.path.includes(file))
                    ?.getValue(),
            `/${name}`,
        );
    await inSession(files, async (host, guest) => {
        await guest.window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect(guest.window.locator('.eq-panel canvas')).toBeVisible();
        await follow(guest).click();
        await guest.window.getByRole('button', { name: 'Control' }).click();
        const slider = guest.window.locator('.slider-input');
        const { height, width, x, y } = (await slider.boundingBox())!;
        const { mouse } = guest.window;
        await mouse.move(x + width / 5, y + height / 2);
        await mouse.down();
        await mouse.move(x + width * 0.6, y + height / 2, { steps: 5 });

        // The value lands in the slider's own file, not in the one shown next.
        await openFile(host, 'other.sl');
        await expect.poll(async () => (await view(guest)).file).toBe('other');
        await mouse.move(x + width * 0.8, y + height / 2, { steps: 5 });
        await mouse.up();
        await expect
            .poll(() => text(host, 'song.sl'))
            .toMatch(/'level', [2-4][.\d]*, 0, 5/);
        for (const peer of [host, guest]) {
            expect(await text(peer, 'other.sl')).toBe(files['other.sl']);
        }
        await expect(pill(guest)).toBeVisible();

        await openFile(host, 'song.sl');
        await expect.poll(async () => (await view(guest)).file).toBe('song');
        await guest.window.locator('.eq-panel canvas').click();
        await expect(pill(guest)).toHaveCount(0);
    });
});
