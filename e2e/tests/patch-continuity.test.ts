/**
 * E2E tests for what a patch update carries over from the patch playing:
 * the engine pairs the modules an edit keeps, and starts a different
 * buffer's patch fresh.
 */

import type { Page } from '@playwright/test';
import { test, expect, runInNewBuffer } from '../fixtures';

type PatchResult = {
    success: boolean;
    moduleIdRemap: Record<string, string>;
};

/** Replaces the active buffer's patch with `code` and runs it. */
const rerun = (window: Page, code: string): Promise<PatchResult> =>
    window.evaluate(async (c) => {
        window.__TEST_API__!.setEditorValue(c);
        await window.__TEST_API__!.executePatch();
        return window.__TEST_API__!.getLastPatchResult();
    }, code);

const PLAYING = 'out: $sine($hzToV(440)).mul(0.5)';
// A track added above renumbers the oscillator and its gain.
const EDITED = `lfo: $sine($hzToV(2)).mul(0.1)\n${PLAYING}`;

test.describe('patch continuity', () => {
    test('an edit carries the modules it keeps over to their new ids', async ({
        window,
    }) => {
        expect((await runInNewBuffer(window, PLAYING)).success).toBe(true);

        const edited = await rerun(window, EDITED);

        expect(edited.success).toBe(true);
        expect(edited.moduleIdRemap).toEqual({
            '$mul-1': '$mul-2',
            '$sine-1': '$sine-2',
        });
    });

    test('a patch run from another buffer carries nothing over', async ({
        window,
    }) => {
        await runInNewBuffer(window, PLAYING);

        const other: PatchResult = await runInNewBuffer(window, EDITED);

        expect(other.success).toBe(true);
        expect(other.moduleIdRemap).toEqual({});
    });
});
