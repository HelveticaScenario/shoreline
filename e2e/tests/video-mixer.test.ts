/**
 * E2E tests for the video mixer: a strip for each labelled picture, whose
 * mute and solo write the label and leave the sound tracks alone, and whose
 * fader and blend write the options of its `.track()`. The tracks of a group
 * stand beside the group's own strip.
 */

import type { Locator, Page } from 'playwright';
import { expect, openUntitledBuffer, runInNewBuffer, test } from '../fixtures';
import { button, colorOf, editorValue, fader, strip } from '../videoMixer';

/** As Prettier prints it, which a click does with the statement it edits. */
const PATCH = [
    'lead: $sine(`c4`)',
    'back: $v.osc(10, $v.time).hsv()',
    'trail$1: $v.src(1).add($v.shape(0.1))',
    'shape: $v.polygon(5).track({ blend: `add` })',
    'show: $v.src(1).track({ blend: `add` })',
].join('\n');

const HIDDEN = /vu-meter--suppressed/;

/** Plays {@link PATCH} with the video mixer open. */
async function play(window: Page) {
    const result = await runInNewBuffer(window, PATCH);
    expect(result.errorMessage ?? '').toBe('');
    expect(result.success).toBe(true);
    await button(window, 'Video Mixer').click();
    // The four tracks, then Main.
    await expect(window.locator('.video-strip')).toHaveCount(5);
}

/** Red and green that add up to yellow in the group `both`, over blue. */
const GROUPED = [
    'back: $v.solid(0, 0, 1)',
    'red$both: $v.solid(1, 0, 0)',
    'green$both: $v.solid(0, 1, 0).track({ blend: `add` })',
    'both: $v.group()',
].join('\n');

/** Plays {@link GROUPED} with the video mixer open. */
async function playGroup(window: Page) {
    const result = await runInNewBuffer(window, GROUPED);
    expect(result.errorMessage ?? '').toBe('');
    expect(result.success).toBe(true);
    await button(window, 'Video Mixer').click();
    // The four tracks, then Main.
    await expect(window.locator('.video-strip')).toHaveCount(5);
}

const blendMenu = (window: Page, name: string) =>
    window.getByRole('combobox', { exact: true, name: `${name}: Blend` });

/** How the engine mixes the track `key` of the patch that plays. */
const mixOf = (window: Page, key: string) =>
    window.evaluate(async (name) => {
        const { updateId } = window.__TEST_API__!.getLastPatchResult()!;
        const mix = await window.electronAPI.synthesizer.getVideoMix(updateId);
        return mix?.strips.find((s) => s.key === name);
    }, key);

/** Presses halfway up a fader and drags it to a quarter in small steps. */
async function dragDown(window: Page, target: Locator) {
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    await window.mouse.move(x, box.y + box.height / 2);
    await window.mouse.down();
    await window.mouse.move(x, box.y + (box.height * 3) / 4, { steps: 20 });
    await window.mouse.up();
}

test.describe('video mixer', () => {
    test('says how to make a video track when there is none', async ({
        window,
    }) => {
        await button(window, 'Video Mixer').click();
        await expect(window.locator('.mixer-panel-empty')).toHaveText(
            'no video tracks — label a picture to show it: shape: $v.polygon(5)',
        );
    });

    test('lists the pictures in line order, with their numbers', async ({
        window,
    }) => {
        await play(window);
        await expect(
            window.locator('.video-strip .vu-meter-header'),
        ).toHaveText(['back', 'trail$1', 'shape', 'show', 'Main']);

        await button(window, 'Audio Mixer').click();
        await expect(window.locator('.vu-meter-label')).toHaveText([
            'lead',
            /./,
        ]);
    });

    test('mute writes the label and dims the strip', async ({ window }) => {
        await play(window);
        await button(window, 'back: Mute').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(PATCH.replace('back:', '_back:'));
        await expect(strip(window, 'back')).toHaveClass(HIDDEN);
        await expect(strip(window, 'shape')).not.toHaveClass(HIDDEN);

        await button(window, 'back: Mute').click();
        await expect.poll(() => editorValue(window)).toBe(PATCH);
        await expect(strip(window, 'back')).not.toHaveClass(HIDDEN);
    });

    test('solo hides the others of its number and no sound track', async ({
        window,
    }) => {
        await play(window);
        await button(window, 'shape: Solo').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(PATCH.replace('shape:', 'S_shape:'));
        await expect(strip(window, 'back')).toHaveClass(HIDDEN);
        await expect(strip(window, 'show')).toHaveClass(HIDDEN);
        await expect(strip(window, 'shape')).not.toHaveClass(HIDDEN);
        await expect(strip(window, 'trail')).not.toHaveClass(HIDDEN);

        await button(window, 'Audio Mixer').click();
        await expect(
            window.locator('.vu-meter[data-vu-key="lead"]'),
        ).not.toHaveClass(HIDDEN);
        await button(window, 'lead: Solo').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(
                PATCH.replace('shape:', 'S_shape:').replace('lead:', 'S_lead:'),
            );
        await button(window, 'Video Mixer').click();
        await expect(strip(window, 'shape')).not.toHaveClass(HIDDEN);
        await expect(strip(window, 'trail')).not.toHaveClass(HIDDEN);
    });

    test('cmd-click on a name moves the cursor to its label', async ({
        window,
    }) => {
        await play(window);
        await openUntitledBuffer(window);
        await expect.poll(() => editorValue(window)).not.toBe(PATCH);

        await strip(window, 'trail')
            .locator('.vu-meter-label')
            .click({ modifiers: ['ControlOrMeta'] });
        await expect.poll(() => editorValue(window)).toBe(PATCH);
        await expect
            .poll(() =>
                window.evaluate(() => window.__TEST_API__!.getCursorOffset()),
            )
            .toBe(PATCH.indexOf('trail$1:'));
    });

    test('undo from a strip takes back its click', async ({ window }) => {
        await play(window);
        await button(window, 'trail: Mute').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(PATCH.replace('trail$1:', '_trail$1:'));
        await window.keyboard.press('ControlOrMeta+z');
        await expect.poll(() => editorValue(window)).toBe(PATCH);
    });

    test('a drag on a fader writes the opacity, and one undo takes it back', async ({
        window,
    }) => {
        await play(window);
        await dragDown(window, fader(window, 'back'));
        await expect
            .poll(() => editorValue(window))
            .toMatch(/back: .*\.track\(\{ opacity: 0\.2\d* \}\)\n/);
        await expect(fader(window, 'back')).toHaveAttribute(
            'aria-valuenow',
            /^0\.2/,
        );
        const shown = await fader(window, 'back').getAttribute('aria-valuenow');
        await expect
            .poll(async () => (await mixOf(window, 'back'))?.levels.opacity)
            .toBe(Number(shown));
        await window.keyboard.press('ControlOrMeta+z');
        await expect.poll(() => editorValue(window)).toBe(PATCH);
    });

    test('the controls change the picture as they move', async ({
        electronApp,
        window,
    }) => {
        const result = await runInNewBuffer(
            window,
            'back: $v.solid(0, 0, 1)\ntop: $v.solid(1, 0, 0)',
        );
        expect(result.errorMessage ?? '').toBe('');
        await button(window, 'Video Mixer').click();
        const color = () => colorOf(electronApp, window);
        await expect.poll(color).toEqual([1, 0, 0]);

        await fader(window, 'top').press('Home');
        await expect.poll(color).toEqual([0, 0, 1]);
        await fader(window, 'top').press('End');
        await expect.poll(color).toEqual([1, 0, 0]);
        await blendMenu(window, 'top').click();
        await window.getByRole('option', { exact: true, name: 'Add' }).click();
        await expect.poll(color).toEqual([1, 0, 1]);
        expect((await mixOf(window, 'top'))?.blend).toBe('add');
        await fader(window, 'Main').press('Home');
        await expect.poll(color).toEqual([0, 0, 0]);
    });

    test('a group shows the mix of its tracks, which its strip fades as one', async ({
        electronApp,
        window,
    }) => {
        await playGroup(window);
        const color = () => colorOf(electronApp, window);
        // Green adds to red in the group, and to no blue under it.
        await expect.poll(color).toEqual([1, 1, 0]);

        await button(window, 'green: Mute').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(GROUPED.replace('green$', '_green$'));
        await expect.poll(color).toEqual([1, 0, 0]);
        await button(window, 'green: Mute').click();

        await button(window, 'green: Solo').click();
        await expect
            .poll(() => editorValue(window))
            .toBe(GROUPED.replace('green$', 'S_green$'));
        await expect.poll(color).toEqual([0, 1, 0]);
        await expect(strip(window, 'red')).toHaveClass(HIDDEN);
        await expect(strip(window, 'back')).toHaveClass(HIDDEN);
        await expect(strip(window, 'both')).not.toHaveClass(HIDDEN);
        await button(window, 'green: Solo').click();

        await fader(window, 'both').press('Home');
        await expect.poll(color).toEqual([0, 0, 1]);
        await expect
            .poll(() => editorValue(window))
            .toBe(`${GROUPED}.track({ opacity: 0 })`);
        await fader(window, 'both').press('End');
        await expect.poll(color).toEqual([1, 1, 0]);

        await button(window, 'both: Mute').click();
        await expect.poll(color).toEqual([0, 0, 1]);
        for (const key of ['red', 'green', 'both']) {
            await expect(strip(window, key)).toHaveClass(HIDDEN);
        }
    });

    test('a group has its tracks beside it, folds them away, and keeps them when renamed', async ({
        electronApp,
        window,
    }, testInfo) => {
        await playGroup(window);
        const group = (name: string) =>
            window.locator(`.vu-group[data-vu-group="${name}"]`);
        const names = group('both').locator('.vu-meter-label');
        await expect(names).toHaveText(['both', 'red', 'green']);
        await window.screenshot({ path: testInfo.outputPath('group.png') });

        await group('both').locator('.vu-group-fold').click();
        await expect(names).toHaveText(['both']);
        await window.screenshot({ path: testInfo.outputPath('folded.png') });
        await expect
            .poll(() => colorOf(electronApp, window))
            .toEqual([1, 1, 0]);
        await group('both').locator('.vu-group-fold').click();
        await expect(names).toHaveText(['both', 'red', 'green']);

        await strip(window, 'both')
            .locator('.vu-meter-label')
            .click({ modifiers: ['ControlOrMeta'] });
        await window.keyboard.press('F2');
        const input = window.locator('.rename-box .rename-input');
        await expect(input).toHaveValue('both', { timeout: 20_000 });
        await input.fill('warm');
        await input.press('Enter');
        await expect
            .poll(() => editorValue(window))
            .toBe(GROUPED.replaceAll('both', 'warm'));
        await window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect(group('warm').locator('.vu-meter-label')).toHaveText([
            'warm',
            'red',
            'green',
        ]);
        await expect
            .poll(() => colorOf(electronApp, window))
            .toEqual([1, 1, 0]);
    });

    test('a right-click on a fader takes its option away', async ({
        window,
    }) => {
        await play(window);
        await dragDown(window, fader(window, 'shape'));
        await expect
            .poll(() => editorValue(window))
            .toMatch(/shape: .*blend: `add`, opacity: 0\.2/);
        await fader(window, 'shape').click({ button: 'right' });
        await expect.poll(() => editorValue(window)).toBe(PATCH);
        await expect(fader(window, 'shape')).toHaveAttribute(
            'aria-valuenow',
            '1',
        );
    });

    test('the keys move a fader', async ({ window }) => {
        await play(window);
        await fader(window, 'back').focus();
        await window.keyboard.press('PageDown');
        await window.keyboard.press('ArrowDown');
        await expect
            .poll(() => editorValue(window))
            .toMatch(/back: .*\.track\(\{ opacity: 0\.89 \}\)/);
    });

    test('Main fades the screen with a call of its own', async ({ window }) => {
        await play(window);
        await dragDown(window, fader(window, 'Main'));
        await expect
            .poll(() => editorValue(window))
            .toMatch(/\n\$v\.setMainOpacity\(0\.2\d*\)\n?$/);
        await fader(window, 'Main').click({ button: 'right' });
        await expect
            .poll(() => editorValue(window))
            .toContain('$v.setMainOpacity(1)');
    });

    test('the blend menu writes the blend, and Normal takes it away', async ({
        window,
    }) => {
        await play(window);
        await blendMenu(window, 'back').click();
        await window
            .getByRole('option', { exact: true, name: 'Soft light' })
            .click();
        await expect
            .poll(() => editorValue(window))
            .toMatch(
                /back: .*\s*\.hsv\(\)\s*\.track\(\{ blend: .softLight. \}\)/,
            );
        await expect(blendMenu(window, 'back')).toHaveText('Soft light');
        await window.keyboard.press('ControlOrMeta+z');
        await expect.poll(() => editorValue(window)).toBe(PATCH);
        await window.keyboard.press('ControlOrMeta+Shift+z');
        await expect
            .poll(() => editorValue(window))
            .toMatch(/blend: .softLight./);
        await blendMenu(window, 'back').click();
        await window
            .getByRole('option', { exact: true, name: 'Normal' })
            .click();
        await expect.poll(() => editorValue(window)).toBe(PATCH);
    });

    test('a code-only drag leaves the picture until the next update', async ({
        window,
    }) => {
        await play(window);
        await window.keyboard.down('Meta');
        await dragDown(window, fader(window, 'back'));
        await window.keyboard.up('Meta');
        await expect
            .poll(() => editorValue(window))
            .toMatch(/back: .*opacity: 0\.2/);
        const ghost = strip(window, 'back').locator(
            '.opacity-fader-thumb--ghost',
        );
        await expect(ghost).toHaveCount(1);
        await expect(fader(window, 'back')).toHaveAttribute(
            'aria-valuenow',
            '1',
        );
        await window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect(ghost).toHaveCount(0);
        await expect(fader(window, 'back')).toHaveAttribute(
            'aria-valuenow',
            /^0\.2/,
        );
    });

    test('a fader that a slider sets takes no input and follows it', async ({
        window,
    }) => {
        const patch =
            "back: $v.osc(10).track({ opacity: $slider('Fade', 0.5, 0, 1) })";
        const result = await runInNewBuffer(window, patch);
        expect(result.errorMessage ?? '').toBe('');
        await button(window, 'Video Mixer').click();
        await expect(fader(window, 'back')).toHaveAttribute(
            'aria-disabled',
            'true',
        );
        await dragDown(window, fader(window, 'back'));
        expect(await editorValue(window)).toBe(patch);

        const level = () =>
            fader(window, 'back')
                .locator('.opacity-fader-scale')
                .evaluate((el) => Number(el.style.getPropertyValue('--level')));
        await expect.poll(level).toBeCloseTo(0.5);
        await window.getByRole('button', { name: 'Control' }).click();
        await window.locator('.slider-input').press('End');
        await expect.poll(level).toBeCloseTo(1);
    });
});
