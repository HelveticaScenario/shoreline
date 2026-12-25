/**
 * E2E tests for drags in the panels: a drag rewrites one value in the code,
 * keeps the rest as it was written, and one undo takes the whole drag back.
 */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';
import { patchText, runPatch, setPatch } from '../patchEditor';
import { MAX_FREQ_HZ, MIN_FREQ_HZ } from '../../src/renderer/eq/eqMath';

/** Drags from one point to another in many small steps. */
async function drag(
    window: Page,
    from: { x: number; y: number },
    to: { x: number; y: number },
): Promise<void> {
    await window.mouse.move(from.x, from.y);
    await window.mouse.down();
    await window.mouse.move(to.x, to.y, { steps: 30 });
    await window.mouse.up();
}

async function middleOf(
    window: Page,
    selector: string,
): Promise<{ x: number; y: number; width: number; height: number }> {
    const target = window.locator(selector).first();
    await expect(target).toBeVisible({ timeout: 10_000 });
    const box = (await target.boundingBox())!;
    return {
        height: box.height,
        width: box.width,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    };
}

/** Undoes once with the keyboard, from wherever the drag left the focus. */
async function undo(window: Page): Promise<void> {
    await window.keyboard.press('ControlOrMeta+z');
}

/** The patch once it differs from `before` and has stopped changing. */
async function settled(window: Page, before: string): Promise<string> {
    let last = before;
    await expect
        .poll(
            async () => {
                const previous = last;
                last = await patchText(window);
                return last !== before && last === previous;
            },
            { intervals: [400] },
        )
        .toBe(true);
    return last;
}

async function play(window: Page, patch: string): Promise<void> {
    await openUntitledBuffer(window);
    await setPatch(window, `${patch}|`);
    await expect(async () => {
        expect(await runPatch(window)).toEqual([]);
    }).toPass({ timeout: 20_000 });
}

test.describe('panel drags', () => {
    test('a slider', async ({ window }) => {
        const patch = `// my levels\nlead: $saw("c3")   .amp( $slider('level', 1, 0, 5) )\nconst after = 'kept'`;
        await play(window, patch);
        await window.getByRole('button', { name: 'Control' }).click();
        const at = await middleOf(window, '.slider-input');
        await drag(
            window,
            { x: at.x - at.width / 2 + at.width / 5, y: at.y },
            { x: at.x + at.width / 4, y: at.y },
        );
        const dragged = await settled(window, patch);
        const value = /\$slider\('level', ([\d.]+), 0, 5\)/.exec(dragged);
        expect(Number(value?.[1])).toBeGreaterThan(3);
        expect(dragged.replace(value![1], '1')).toBe(patch);
        await undo(window);
        await expect.poll(() => patchText(window)).toBe(patch);
        await window.keyboard.press('ControlOrMeta+Shift+z');
        await expect.poll(() => patchText(window)).toBe(dragged);
        await undo(window);
        await expect.poll(() => patchText(window)).toBe(patch);
    });

    test('a slider bound with `:=`', async ({ window }) => {
        const patch = `lead: $saw('c3').amp(level := $slider('level', 1, 0, 5)).lpf(level)`;
        await play(window, patch);
        await window.getByRole('button', { name: 'Control' }).click();
        const at = await middleOf(window, '.slider-input');
        await drag(
            window,
            { x: at.x - at.width / 2 + at.width / 5, y: at.y },
            { x: at.x + at.width / 4, y: at.y },
        );
        const dragged = await settled(window, patch);
        expect(dragged).toMatch(
            /^lead: \$saw\('c3'\)\.amp\(level := \$slider\('level', [\d.]+, 0, 5\)\)\.lpf\(level\)$/,
        );
        await undo(window);
        await expect.poll(() => patchText(window)).toBe(patch);
    });

    test('an EQ section', async ({ window }) => {
        const patch = `// tone\nlead: $saw("c3").eq({ sections: [{ freq: '1000hz', gain: 0 }] })`;
        await play(window, patch);
        await expect
            .poll(() =>
                window.evaluate(
                    () => window.__TEST_API__!.getEqPanels().length,
                ),
            )
            .toBe(1);
        const canvas = await middleOf(window, '.eq-panel canvas');
        // The node of a 1 kHz section at 0 dB, on the graph's log scale.
        const left = canvas.x - canvas.width / 2 + 30;
        const right = canvas.x + canvas.width / 2 - 6;
        const top = canvas.y - canvas.height / 2 + 6;
        const bottom = canvas.y + canvas.height / 2 - 16;
        const node = {
            x:
                left +
                (Math.log(1000 / MIN_FREQ_HZ) /
                    Math.log(MAX_FREQ_HZ / MIN_FREQ_HZ)) *
                    (right - left),
            y: (top + bottom) / 2,
        };
        await drag(window, node, { x: node.x, y: node.y - 30 });
        const dragged = await settled(window, patch);
        expect(dragged).toMatch(
            /^\/\/ tone\nlead: \$saw\("c3"\)\.eq\(\{ sections: \[\{ freq: '[\d.]+hz', gain: [\d.]+ \}\] \}\)$/,
        );
        await undo(window);
        await expect.poll(() => patchText(window)).toBe(patch);
    });

    for (const { name, selector, patch, dragBy, want } of [
        {
            dragBy: -40,
            name: 'a mixer fader',
            patch: `// mix\nlead$2: $saw("c3").track({ gain: 2, pan: 1 })`,
            selector: '.vu-meter[data-vu-key="lead"] .vu-meter-canvas',
            want: /^\/\/ mix\nlead\$2: \$saw\("c3"\)\.track\(\{ gain: [\d.]+, pan: 1 \}\)$/,
        },
        {
            dragBy: -20,
            name: 'a pan knob',
            patch: `// mix\nlead: $saw("c3").track({ gain: 2, pan: 1 })`,
            selector: '.vu-meter[data-vu-key="lead"] .vu-pan-knob',
            want: /^\/\/ mix\nlead: \$saw\("c3"\)\.track\(\{ gain: 2, pan: [\d.]+ \}\)$/,
        },
        {
            dragBy: -20,
            name: 'a send dial',
            patch: `// mix\nlead: $saw("c3").track({ sends: [verb, 1] })\nverb: $bus()`,
            selector: '.vu-meter[data-vu-key="lead"] .vu-send-knob',
            want: /^\/\/ mix\nlead: \$saw\("c3"\)\.track\(\{ sends: \[verb, [\d.]+\] \}\)\nverb: \$bus\(\)$/,
        },
        {
            dragBy: -20,
            name: 'a send dial that adds the send',
            patch: `// mix\nlead: $saw("c3")\nverb: $bus()`,
            selector: '.vu-meter[data-vu-key="lead"] .vu-send-knob',
            want: /^\/\/ mix\nlead: \$saw\(.c3.\)\.track\(\{ sends: \[verb, [\d.]+\] \}\)\nverb: \$bus\(\)$/,
        },
    ]) {
        test(name, async ({ window }) => {
            await play(window, patch);
            await window.evaluate(() =>
                window.__TEST_API__!.setMixerVisible(true),
            );
            const at = await middleOf(window, selector);
            await drag(window, at, { x: at.x, y: at.y + dragBy });
            const dragged = await settled(window, patch);
            expect(dragged).toMatch(want);
            await undo(window);
            await expect.poll(() => patchText(window)).toBe(patch);
        });
    }
});
