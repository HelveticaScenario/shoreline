/**
 * E2E test for the trace tool: a workspace picture opens in the tool, traces
 * live as a control moves, and saves as an SVG that the `$svg` snippet it
 * offers draws.
 *
 * The native file-explorer menu cannot be clicked from Playwright, so the test
 * sends the menu's "Trace to SVG..." command from the main process.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
    chooseSelectOption,
    test,
    expect,
    openUntitledBuffer,
} from '../fixtures';

test('a picture traces into an SVG drawing', async ({
    electronApp,
    window,
}) => {
    const workspace = await electronApp.evaluate(
        () => process.env.E2E_WORKSPACE as string,
    );
    // A black ring on white, drawn by the renderer's own canvas.
    const png = await window.evaluate(async () => {
        const canvas = new OffscreenCanvas(200, 200);
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#fff';
        context.fillRect(0, 0, 200, 200);
        context.strokeStyle = '#000';
        context.lineWidth = 12;
        context.beginPath();
        context.arc(100, 100, 60, 0, Math.PI * 2);
        context.stroke();
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    fs.mkdirSync(path.join(workspace, 'pictures'));
    fs.writeFileSync(
        path.join(workspace, 'pictures', 'ring.png'),
        Buffer.from(png),
    );

    await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send(
            'ui:on-context-menu-command',
            { command: 'trace', path: 'pictures/ring.png' },
        );
    });

    const dialog = window.getByRole('dialog', { name: 'Trace to SVG' });
    await expect(dialog).toBeVisible();
    // A ring has an outer and an inner edge.
    await expect(dialog.getByText(/^2 strokes,/)).toBeVisible();

    // Range inputs cannot be filled; set the value as a drag would.
    await dialog.getByLabel('Most').evaluate((input: HTMLInputElement) => {
        Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
        )!.set!.call(input, '1');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(dialog.getByText(/^1 stroke,/)).toBeVisible();

    await dialog.getByRole('button', { name: 'Save SVG' }).click();
    await expect(
        dialog.getByText(/^Saved \/pictures\/ring\.trace\.svg\./),
    ).toBeVisible();
    await expect(dialog.locator('pre')).toContainText(
        "$svg('/pictures/ring.trace.svg'",
    );
    await expect(dialog.locator('pre')).toContainText('beam: $v.scopeXY(pen)');

    const svg = fs.readFileSync(
        path.join(workspace, 'pictures', 'ring.trace.svg'),
        'utf8',
    );
    // One stroke, in one top-level group, with its curves kept.
    expect(svg).toMatch(
        /^<svg [^>]*><g><path d="M [^M]* C [^M]*"[^>]*\/><\/g><\/svg>$/,
    );

    const snippet = await dialog.locator('pre').innerText();
    await window.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await openUntitledBuffer(window);
    await window.evaluate(
        (code) => window.__TEST_API__!.setEditorValue(code),
        snippet,
    );
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    await expect
        .poll(() =>
            window.evaluate(() => window.__TEST_API__!.getLastPatchResult()),
        )
        .toMatchObject({ success: true });
});

test('a video traces into one frame group per sampled frame', async ({
    electronApp,
    window,
}) => {
    const workspace = await electronApp.evaluate(
        () => process.env.E2E_WORKSPACE as string,
    );
    // Two seconds of a black square sliding across white.
    fs.mkdirSync(path.join(workspace, 'clips'));
    fs.copyFileSync(
        path.join(__dirname, '..', 'fixtures', 'sliding-square.webm'),
        path.join(workspace, 'clips', 'square.webm'),
    );

    await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send(
            'ui:on-context-menu-command',
            { command: 'trace', path: 'clips/square.webm' },
        );
    });

    const dialog = window.getByRole('dialog', { name: 'Trace to SVG' });
    await expect(dialog.getByText(/^1 stroke,/)).toBeVisible();
    await chooseSelectOption(
        window,
        dialog.getByRole('combobox', { name: 'Frame rate' }),
        '6 fps',
    );
    await dialog.getByRole('button', { name: 'Trace 12 frames' }).click();
    await expect(dialog.getByText(/^12 frames at 6 fps,/)).toBeVisible({
        timeout: 20_000,
    });

    await dialog.getByRole('button', { name: 'Save SVG' }).click();
    await expect(dialog.locator('pre')).toContainText(
        "frame: $ramp('0.5hz').range(0, 2)",
    );
    const svg = fs.readFileSync(
        path.join(workspace, 'clips', 'square.trace.svg'),
        'utf8',
    );
    expect(svg).toContain('data-fps="6"');
    const frames = svg.match(/^<g><path d="M [^"]+"[^>]*\/><\/g>$/gm) ?? [];
    expect(frames).toHaveLength(12);
    // The square slides right, so the first frame's strokes start left of the last's.
    const startX = (frame: string) => Number(frame.split(' ')[2]);
    expect(startX(frames[0])).toBeLessThan(startX(frames[11]));

    const snippet = await dialog.locator('pre').innerText();
    await window.keyboard.press('Escape');
    await openUntitledBuffer(window);
    await window.evaluate(
        (code) => window.__TEST_API__!.setEditorValue(code),
        snippet,
    );
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    await expect
        .poll(() =>
            window.evaluate(() => window.__TEST_API__!.getLastPatchResult()),
        )
        .toMatchObject({ success: true });
});
