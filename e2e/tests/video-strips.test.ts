/**
 * E2E tests for what a strip of the video mixer holds beside its fader and
 * blend: the knobs that place and color its picture, and the live picture. In a
 * lower panel a strip shows fewer parts.
 */

import type { Page } from 'playwright';
import { dragBy, expect, runInNewBuffer, test } from '../fixtures';
import { button, colorOf, editorValue, fader, strip } from '../videoMixer';

/** Plays `patch` with the video mixer open on its strips, Main's included. */
async function play(window: Page, patch: string, strips: number) {
    const result = await runInNewBuffer(window, patch);
    expect(result.errorMessage ?? '').toBe('');
    expect(result.success).toBe(true);
    await button(window, 'Video Mixer').click();
    await expect(window.locator('.video-strip')).toHaveCount(strips);
}

const knob = (window: Page, name: string) =>
    window.getByRole('slider', { exact: true, name });

/** The parts of a strip that show, top to bottom, and any that is cut or lies
 *  over another. */
const layoutOf = (window: Page, key: string) =>
    strip(window, key).evaluate((el) => {
        const body = el.querySelector('.video-strip-body')!;
        const frame = body.getBoundingClientRect();
        const surface = el
            .closest('.mixer-panel-scroll')!
            .getBoundingClientRect();
        const wrong: string[] = [];
        if (frame.bottom > surface.bottom) {
            wrong.push('strip');
        }
        const parts = {
            picture: '.strip-picture',
            knobs: '.video-knobs',
            blend: '.blend-menu',
            buttons: '.video-strip-buttons',
        };
        const shown: string[] = [];
        const faderLeft = body
            .querySelector('.opacity-fader')!
            .getBoundingClientRect().left;
        let above = frame.top;
        for (const [name, selector] of Object.entries(parts)) {
            const part = body.querySelector(selector)!;
            // What is drawn of the knobs, whose row reaches into its margins.
            const boxes = [part, ...part.querySelectorAll('.video-knob')]
                .slice(name === 'knobs' ? 1 : 0)
                .map((box) => box.getBoundingClientRect())
                .filter((box) => box.height > 0);
            if (boxes.length === 0) {
                continue;
            }
            shown.push(name);
            const top = Math.min(...boxes.map((box) => box.top));
            const bottom = Math.max(...boxes.map((box) => box.bottom));
            const right = Math.max(...boxes.map((box) => box.right));
            if (
                top < above - 0.5 ||
                bottom > frame.bottom + 0.5 ||
                right > faderLeft + 0.5
            ) {
                wrong.push(name);
            }
            above = bottom;
        }
        return { shown, wrong };
    });

/** The red, green and blue in the middle of a strip's picture, each 0 or 1. */
const stripColor = (window: Page, key: string) =>
    strip(window, key)
        .locator('.strip-picture')
        .evaluate((canvas: HTMLCanvasElement) =>
            [
                ...canvas
                    .getContext('2d')!
                    .getImageData(canvas.width / 2, canvas.height / 2, 1, 1)
                    .data,
            ]
                .slice(0, 3)
                .map((level) => Math.round(level / 255)),
        );

test.describe('video strips', () => {
    test('lose their parts one by one as the panel gets lower', async ({
        window,
    }, testInfo) => {
        await play(
            window,
            [
                'back: $v.solid(0, 0, 1)',
                'red$both: $v.solid(1, 0, 0)',
                'both: $v.group()',
            ].join('\n'),
            4,
        );
        await window.screenshot({ path: testInfo.outputPath('strips.png') });
        const panel = window.locator('#app-bottom-panel');
        const sash = window.getByRole('separator', {
            name: 'Resize bottom panel',
        });
        const heightOf = async () =>
            Math.round((await panel.boundingBox())!.height);
        /** What a strip shows, with what goes first at the front. */
        const LAYOUTS = [
            ['picture', 'knobs', 'blend', 'buttons'],
            ['picture', 'blend', 'buttons'],
            ['blend', 'buttons'],
            ['buttons'],
        ];
        for (const key of ['back', 'red']) {
            expect((await layoutOf(window, key)).shown).toEqual(LAYOUTS[0]);
        }

        const seen = { back: new Set([0]), red: new Set([0]) };
        const start = await heightOf();
        for (let height = start; height > 84;) {
            const next = Math.max(84, height - 6);
            await dragBy(window, sash, { x: 0, y: height - next });
            await expect.poll(heightOf).toBe(next);
            height = next;
            for (const key of ['back', 'red'] as const) {
                const { shown, wrong } = await layoutOf(window, key);
                expect(wrong, `${key} at ${height}`).toEqual([]);
                seen[key].add(
                    LAYOUTS.findIndex((l) => l.join() === shown.join()),
                );
            }
        }
        await window.screenshot({ path: testInfo.outputPath('lowest.png') });
        // Each in turn, and never back.
        expect([...seen.back]).toEqual([0, 1, 2, 3]);
        expect([...seen.red]).toEqual([0, 1, 2, 3]);
        await expect(button(window, 'back: Mute')).toBeVisible();
        await expect(fader(window, 'back')).toBeVisible();
    });

    test('a drag on a knob moves the picture and is one undo step', async ({
        electronApp,
        window,
    }) => {
        const patch = 'back: $v.solid(0, 0, 1)\ntop: $v.solid(1, 0, 0)';
        await play(window, patch, 3);
        const color = () => colorOf(electronApp, window);
        await expect.poll(color).toEqual([1, 0, 0]);

        const box = (await knob(window, 'top: X').boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await window.mouse.move(x, y);
        await window.mouse.down();
        await window.mouse.move(x, y - 40, { steps: 10 });
        // The picture stands clear of the middle while the knob is held.
        await expect.poll(color).toEqual([0, 0, 1]);
        await window.mouse.up();
        await expect
            .poll(() => editorValue(window))
            .toBe(`${patch}.track({ x: 0.8 })`);
        await window.keyboard.press('ControlOrMeta+z');
        await expect.poll(() => editorValue(window)).toBe(patch);
    });

    test('a picture keeps moving while its track is muted', async ({
        window,
    }) => {
        await play(window, 'back: $v.osc(10, $v.time).hsv()', 2);
        /** The whole picture as one text, empty while it is black. */
        const picture = () =>
            strip(window, 'back')
                .locator('.strip-picture')
                .evaluate((canvas: HTMLCanvasElement) => {
                    const { data } = canvas
                        .getContext('2d')!
                        .getImageData(0, 0, canvas.width, canvas.height);
                    return data.some((level, i) => i % 4 !== 3 && level > 0)
                        ? canvas.toDataURL()
                        : '';
                });
        const expectMoving = async () => {
            await expect.poll(picture).not.toBe('');
            const first = await picture();
            await expect.poll(picture).not.toBe(first);
        };
        await expectMoving();
        await button(window, 'back: Mute').click();
        await expect(strip(window, 'back')).toHaveClass(/vu-meter--suppressed/);
        await expectMoving();
        await expectMoving();
    });

    test('a picture shows what the knobs do and not the fader', async ({
        electronApp,
        window,
    }) => {
        await play(window, 'back: $v.solid(1, 0, 0)', 2);
        const shown = () => stripColor(window, 'back');
        await expect.poll(shown).toEqual([1, 0, 0]);

        await fader(window, 'back').press('Home');
        await expect
            .poll(() => colorOf(electronApp, window))
            .toEqual([0, 0, 0]);
        // Half a turn of hue makes red cyan.
        await knob(window, 'back: Hue').press('End');
        await expect.poll(shown).toEqual([0, 1, 1]);
        await knob(window, 'back: Zoom').press('Home');
        await expect.poll(shown).toEqual([0, 0, 0]);
    });
});
