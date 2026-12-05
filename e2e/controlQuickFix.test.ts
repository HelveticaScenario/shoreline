/**
 * Which params the lightbulb offers to put on a control: an audio input gets
 * none, and the params of an API method get one.
 */

import { test, expect, openUntitledBuffer } from './fixtures';
import { actionTitles, setPatch, trigger } from './patchEditor';

const QUICK_FIX = 'editor.action.quickFix';
const WRAP = /Wrap .*\$slider/;

test.describe('control quick-fixes', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
    });

    test('an audio input offers no wrap', async ({ window }) => {
        // The server is up once it offers to wrap the cutoff beside the input.
        await setPatch(window, `out: $lpf(0.5, 2.|5)`);
        await actionTitles(window, QUICK_FIX, 'in $slider');
        await window.keyboard.press('Escape');

        await setPatch(window, `out: $lpf(0.|5, 2.5)`);
        await trigger(window, QUICK_FIX);
        const rows = window.locator('.action-widget .monaco-list-row');
        await expect(rows.first()).toBeVisible({ timeout: 20_000 });
        expect(
            (await rows.allInnerTexts()).filter((t) => WRAP.test(t)),
        ).toEqual([]);
    });

    test('API method params still get controls', async ({ window }) => {
        await setPatch(window, `out: $saw('a3').track(|)`);
        const titles = await actionTitles(window, QUICK_FIX, `'gain'`);
        expect(titles.some((t) => t.includes(`'gain'`))).toBe(true);
    });
});
