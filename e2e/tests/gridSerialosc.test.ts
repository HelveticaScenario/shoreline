/**
 * E2E tests for `$grid` on a monome grid: a fake serialosc with a 16×8 grid
 * plugged in stands in for the hardware, so the app finds it, lights it and
 * takes its key presses as it would a real grid's.
 */
import type { Page } from '@playwright/test';

import {
    startFakeSerialosc,
    type FakeSerialosc,
} from '../../src/main/grid/__tests__/fakeSerialosc';
import { BUTTONS, GRID_COLS } from '../../src/shared/grid/layout';
import { expect, openUntitledBuffer, test as base } from '../fixtures';
import { patchText, runPatch } from '../patchEditor';

const test = base.extend<{ grid: FakeSerialosc }>({
    // Playwright requires an object-destructured first parameter for fixtures.
    // oxlint-disable-next-line no-empty-pattern
    grid: async ({}, provide) => {
        const grid = await startFakeSerialosc();
        await provide(grid);
        grid.close();
    },
    appEnv: async ({ grid }, provide) =>
        provide({ SHORELINE_SERIALOSC_PORT: String(grid.port) }),
});

async function runCode(window: Page, code: string): Promise<void> {
    await openUntitledBuffer(window);
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
    expect(await runPatch(window)).toEqual([]);
}

/** The level of the key at `x`, `y`. */
const level = (grid: FakeSerialosc, x: number, y: number) =>
    grid.levels()[y * GRID_COLS + x];

/** A press and release, the gap between them long enough to read as a tap. */
async function tap(
    window: Page,
    grid: FakeSerialosc,
    x: number,
    y: number,
): Promise<void> {
    grid.press(x, y, true);
    await window.waitForTimeout(50);
    grid.press(x, y, false);
}

test.describe('$grid on a monome grid', () => {
    test('the grid lights the $grid tabs, and its presses edit and switch them', async ({
        grid,
        window,
    }) => {
        await runCode(
            window,
            [
                "a: $sine($grid('<c3 - - ->*16'))",
                "const d = $grid('<bd - - -, - - sd ->*16', { mode: 'kit' })",
                'k: $sine(d.k.bd._gate)',
            ].join('\n'),
        );

        // Holding the tab button shows two tabs, the first selected.
        const [tx, ty] = BUTTONS.tabs;
        await expect.poll(() => level(grid, tx, ty)).toBe(4);
        grid.press(tx, ty, true);
        await expect
            .poll(() => [
                level(grid, 0, 0),
                level(grid, 1, 0),
                level(grid, 2, 0),
            ])
            .toEqual([15, 4, 0]);
        grid.press(tx, ty, false);
        expect(
            grid.deviceMessages.some(
                (m) => m.address === '/shoreline/grid/led/level/map',
            ),
        ).toBe(true);

        // A step of the note `$grid` takes the note to its left.
        await tap(window, grid, 2, 0);
        await expect
            .poll(() => patchText(window))
            .toContain("a: $sine($grid('<c3 - c3 ->*16'))");
        await expect.poll(() => level(grid, 2, 0)).toBeGreaterThan(1);

        // The second tab selects the kit `$grid`, whose first lane takes the
        // next press.
        grid.press(tx, ty, true);
        await tap(window, grid, 1, 0);
        await expect
            .poll(() => [level(grid, 0, 0), level(grid, 1, 0)])
            .toEqual([4, 15]);
        grid.press(tx, ty, false);
        await tap(window, grid, 2, 0);
        await expect
            .poll(() => patchText(window))
            .toContain(
                "$grid(`\n  <\n    bd - bd -,\n    -  - sd -\n  >*16\n`, { mode: 'kit' })",
            );
        expect(await patchText(window)).toContain(
            "a: $sine($grid('<c3 - c3 ->*16'))",
        );
    });
});
