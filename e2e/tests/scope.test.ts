/**
 * E2E tests for interactive oscilloscope controls in the real Electron app:
 * - Default steady ROLL / 500 ms / [-5, 5] + live pitch readout
 * - One-shot Auto scaling (timebase, range, TRIG/ROLL) & single-step undo
 * - Mode toggles (ROLL / TRIG / SINGLE / re-arm) & range/polarity edits staying responsive
 * - Split stereo header bar & Trigger source (`SRC` / `SYNC` / `Per lane`)
 * - Headless `$eq` spectrum coexisting with visible `.scope({ timebase: 40 })`
 */

import {
    chooseSelectOption,
    test,
    expect,
    openUntitledBuffer,
} from '../fixtures';

const getCode = (window: import('@playwright/test').Page) =>
    window.evaluate(() => window.__TEST_API__!.getEditorValue());

async function runPatch(
    window: import('@playwright/test').Page,
    code: string,
): Promise<void> {
    await window.evaluate((p) => window.__TEST_API__!.setEditorValue(p), code);
    await window.evaluate(() => window.__TEST_API__!.executePatch());
}

test.describe('scope controls', () => {
    test('default ROLL, Auto scaling, mode toggles, range edits, and single-step undo', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        const initialPatch = `lead: $sine('c4').amp(1.5).scope()`;
        await runPatch(window, initialPatch);

        const wrap = window.locator('.scope-canvas-wrap').first();
        await expect(wrap).toBeVisible({ timeout: 15_000 });

        // Starts steady in ROLL at 500 ms and detects ~261.6 Hz · c4.
        const modeBadge = wrap.locator('.scope-mode-badge');
        const signalLine = wrap.locator('.scope-signal-line');
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText('ROLL');
        await expect(signalLine).toContainText('c4', { timeout: 10_000 });

        // Click Auto -> snaps to periodic audio timebase (10 ms), range ([-2, 2]), and TRIG.
        await wrap.locator('.scope-overlay-auto').click();
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText(
            'TRIG',
            { timeout: 5_000 },
        );
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/timebase:\s*10/);
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/range:\s*\[-2,\s*2\]/);
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/trigger:\s*true/);

        // Re-execute with the Auto-written config, then undo in one step and re-execute -> returns to ROLL.
        await window.evaluate(() => window.__TEST_API__!.executePatch());
        await window.evaluate(() => {
            const ed = (window as any).monaco?.editor
                ?.getEditors()
                .find((e: any) => e.getModel()?.getValue().includes('.scope('));
            if (ed) {
                ed.focus();
                ed.trigger('test', 'undo', null);
            }
        });
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toBe(initialPatch);

        // Toggle ROLL -> TRIG -> SINGLE (HELD) -> polarity edit + re-execute -> ROLL.
        await runPatch(window, `lead: $sine('c4').amp(2.5).scope()`);
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText(
            'ROLL',
            { timeout: 5_000 },
        );
        await modeBadge.click();
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText(
            'TRIG',
            { timeout: 5_000 },
        );

        const singleBtn = wrap.locator('.scope-overlay-single');
        await expect(singleBtn).toBeVisible();
        await singleBtn.click();
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText(
            'HELD',
            { timeout: 5_000 },
        );
        await expect(wrap.locator('.scope-overlay-rearm')).toBeVisible();

        // Controls stay wired after a re-run, whichever order the view zones
        // register their canvases and the new patch's views arrive in.
        await wrap.locator('.scope-overlay-polarity').click();
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/range:\s*\[0,\s*5\]/);
        await chooseSelectOption(
            window,
            wrap.locator('.scope-overlay-range'),
            '2V',
        );
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/range:\s*\[0,\s*2\]/);
        await window.evaluate(() => window.__TEST_API__!.executePatch());

        // Switching back to ROLL after range edit + re-execute must still work.
        await modeBadge.click();
        await expect(modeBadge.locator('.scope-mode-label')).toHaveText(
            'ROLL',
            { timeout: 5_000 },
        );
    });

    test('split stereo header bar triggerSource (`SRC`/`SYNC`/`Per lane`) and $eq coexistence', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        const stereoPatch = [
            `const eqd = $stereo($sine('c4'), $sine('e4')).eq({ sections: [{ type: 'peak', freq: 'c5', gain: 0, q: 1 }] })`,
            `out: eqd.scope({ split: 'stereo', timebase: 40 })`,
        ].join('\n');
        await runPatch(window, stereoPatch);

        const groupBar = window.locator('.scope-group-bar').first();
        await expect(groupBar).toBeVisible({ timeout: 15_000 });
        const panes = window.locator('.scope-canvas-wrap');
        await expect(panes).toHaveCount(2);

        // Pick L as trigger source -> switches to TRIG with L=SRC, R=SYNC and writes triggerSource: 'L'.
        const trigSelect = groupBar.locator('.scope-overlay-trigger');
        await chooseSelectOption(window, trigSelect, 'L');

        await expect(panes.nth(0).locator('.scope-mode-label')).toHaveText(
            'SRC',
            { timeout: 5_000 },
        );
        await expect(panes.nth(1).locator('.scope-mode-label')).toHaveText(
            'SYNC',
            { timeout: 5_000 },
        );
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/triggerSource:\s*['"`]L['"`]/);

        // Both panes still detect their own pitches cleanly (not stripped by headless $eq scope).
        await expect(panes.nth(0).locator('.scope-signal-line')).toContainText(
            'c4',
            { timeout: 10_000 },
        );
        await expect(panes.nth(1).locator('.scope-signal-line')).toContainText(
            'e4',
            { timeout: 10_000 },
        );

        // Switch back to Per lane -> both show TRIG, triggerSource removed from code.
        await chooseSelectOption(window, trigSelect, 'Per lane');
        await expect(panes.nth(0).locator('.scope-mode-label')).toHaveText(
            'TRIG',
            { timeout: 5_000 },
        );
        await expect(panes.nth(1).locator('.scope-mode-label')).toHaveText(
            'TRIG',
            { timeout: 5_000 },
        );
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .not.toContain('triggerSource');

        // A pane too narrow for its readouts keeps its mode button.
        const pane = panes.nth(0);
        await pane.evaluate((el) => {
            el.style.flex = '0 0 200px';
        });
        await expect(pane.locator('.scope-signal-line')).toBeHidden();
        await pane.locator('.scope-mode-badge').click();
        await expect(pane.locator('.scope-mode-label')).toHaveText('ROLL', {
            timeout: 5_000,
        });
    });

    test('paused scope controls keep working after Stop (timebase zoom, ROLL/TRIG toggle, Auto)', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        await runPatch(window, `lead: $sine('a4').amp(3).scope()`);

        const wrap = window.locator('.scope-canvas-wrap').first();
        await expect(wrap).toBeVisible({ timeout: 15_000 });
        await expect(wrap.locator('.scope-signal-line')).toContainText('a4', {
            timeout: 10_000,
        });

        // Picking the option already shown leaves the patch as it is, and a
        // menu opened with the mouse gives the focus back to the code.
        const codeFocused = () =>
            window.evaluate(
                () => !!document.activeElement?.closest('.monaco-editor'),
            );
        await window.evaluate(() => {
            (window as any).monaco.editor
                .getEditors()
                .find((e: any) => e.getModel()?.getValue().includes('.scope('))
                .focus();
        });
        const shownCode = await getCode(window);
        await chooseSelectOption(
            window,
            wrap.locator('.scope-overlay-timebase'),
            '500 ms',
        );
        await expect.poll(codeFocused).toBe(true);
        expect(await getCode(window)).toBe(shownCode);

        // Stop playback; controls must continue updating the frozen full-rate ring.
        await window.getByRole('button', { name: /Stop/ }).click();

        // Zoom the timebase from its menu, which Escape closes unchanged.
        const timebase = wrap.locator('.scope-overlay-timebase');
        const firstOption = window.getByRole('option').first();
        await timebase.click();
        await expect(firstOption).toBeVisible();
        await window.keyboard.press('Escape');
        await expect(firstOption).toBeHidden();
        await expect(timebase).toHaveText('500 ms');
        await chooseSelectOption(window, timebase, '20 ms');
        await expect(timebase).toHaveText('20 ms');
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/timebase:\s*20/);

        // Click Auto while paused -> fits timebase (5 or 10 ms), range ([-5, 5]), and TRIG.
        await wrap.locator('.scope-overlay-auto').click();
        const modeLabel = wrap.locator('.scope-mode-badge .scope-mode-label');
        await expect(modeLabel).toHaveText('TRIG', { timeout: 5_000 });
        await expect
            .poll(() => getCode(window), { timeout: 5_000 })
            .toMatch(/range:\s*\[-5,\s*5\]/);

        // Toggle back to ROLL while paused -> updates immediately.
        await wrap.locator('.scope-mode-badge').click();
        await expect(modeLabel).toHaveText('ROLL', { timeout: 5_000 });
    });
});
