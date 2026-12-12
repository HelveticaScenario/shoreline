import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BUTTONS } from '../../../shared/grid/layout';
import { execPatch } from '../../dsl/__tests__/patchQueries';
import { GridController } from '../controller';
import { GridSession } from '../session';
import type { GridSurface } from '../surface';

/** A grid that records each frame and plays presses as `press` gives them. */
function fakeSurface() {
    const [cols, rows] = [16, 8];
    const frames: Uint8Array[] = [];
    let onKey: ((x: number, y: number, down: boolean) => void) | null = null;
    let stopped = 0;
    const surface: GridSurface = {
        cols,
        draw: (levels) => frames.push(levels),
        keys: (handler) => {
            onKey = handler;
            return () => {
                onKey = null;
                stopped++;
            };
        },
        rows,
    };
    return {
        frames,
        listening: () => onKey !== null,
        level: (x: number, y: number) => frames.at(-1)![y * cols + x],
        stopped: () => stopped,
        surface,
        press: (x: number, y: number, down: boolean) => onKey!(x, y, down),
        tap: (x: number, y: number) => {
            onKey!(x, y, true);
            onKey!(x, y, false);
        },
    };
}

/** A controller over a session playing `patch`, its playheads at `at`. */
function harness(patch: string) {
    const steps: [string, string][] = [];
    const lives: [string, number, boolean, boolean][] = [];
    const session = new GridSession({
        moduleParams: () => ({}),
        sendSelected: () => {},
        sendSteps: (id, { steps: text }) => steps.push([id, text]),
        playLiveNote: (...note) => lives.push(note),
        setModuleParam: () => {},
        updates: () => ({ applied: 0, cancelled: 0 }),
    });
    session.patchSubmitted(execPatch(patch), 1, false);
    const at = { positions: [] as number[] };
    const controller = new GridController({
        positions: (ids) => ids.map((_, t) => at.positions[t] ?? NaN),
        session,
    });
    return { at, controller, lives, session, steps };
}

const TWO_GRIDS =
    "a: $sine($grid('<c3 - - ->*4'))\nb: $sine($grid('<e3 - - ->*4'))";

describe('the grid controller', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('a press on the grid reaches the session', () => {
        const { controller, session, steps } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        grid.tap(2, 0);
        expect(steps).toEqual([['$grid-1', '<c3 - c3 ->*4']]);
        const [tx, ty] = BUTTONS.tabs;
        grid.press(tx, ty, true);
        grid.tap(1, 0);
        grid.press(tx, ty, false);
        expect(session.selected).toBe('$grid-2');
        controller.stop();
    });

    test('a pad plays live through the session once live is on', () => {
        for (const [patch, pad, kit] of [
            ["a: $sine($grid('<c3 - - ->*4'))", [0, 7], false],
            ["a: $sine($grid('<bd - - ->*4', { mode: 'kit' }))", [0, 7], true],
        ] as const) {
            const { controller, lives } = harness(patch);
            const grid = fakeSurface();
            controller.setSurface(grid.surface);
            grid.tap(...BUTTONS.live);
            grid.tap(...pad);
            expect(lives.map(([id, , k, on]) => [id, k, on])).toEqual([
                ['$grid-1', kit, true],
                ['$grid-1', kit, false],
            ]);
            controller.stop();
        }
    });

    test('a frame draws a level per key', () => {
        const { controller } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        controller.frame();
        expect(grid.frames.at(-1)).toHaveLength(16 * 8);
        // The first step plays c3.
        expect(grid.level(0, 0)).toBeGreaterThan(grid.level(1, 0));
        controller.stop();
    });

    test('draws a frame every 16 ms until stopped', () => {
        const { controller } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        vi.advanceTimersByTime(160);
        expect(grid.frames).toHaveLength(10);
        controller.stop();
        expect(grid.stopped()).toBe(1);
        expect(grid.listening()).toBe(false);
        vi.advanceTimersByTime(160);
        expect(grid.frames).toHaveLength(10);
        controller.frame();
        expect(grid.frames).toHaveLength(10);
    });

    test('a press redraws at once', () => {
        const { controller } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        grid.tap(2, 0);
        expect(grid.frames).toHaveLength(2);
        expect(grid.level(2, 0)).toBe(grid.level(0, 0));
        controller.stop();
    });

    test('lights the playhead, and flashes a tab as it starts a step', () => {
        const { at, controller } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        at.positions = [0.5, 0];
        vi.advanceTimersByTime(16);
        expect(grid.level(2, 0)).toBe(15);
        const [tx, ty] = BUTTONS.tabs;
        grid.press(tx, ty, true);
        expect(grid.level(0, 0)).toBe(15);
        expect(grid.level(1, 0)).toBe(8);
        vi.advanceTimersByTime(112);
        expect(grid.level(1, 0)).toBe(4);
        controller.stop();
    });

    test('a flash ends halfway through its step, so steps back to back blink', () => {
        const { at, controller } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        const [tx, ty] = BUTTONS.tabs;
        grid.press(tx, ty, true);
        // The second grid plays 4 steps to a cycle; it starts a step at 0.
        at.positions = [0, 0.01];
        vi.advanceTimersByTime(16);
        expect(grid.level(1, 0)).toBe(8);
        at.positions = [0, 0.15];
        vi.advanceTimersByTime(16);
        expect(grid.level(1, 0)).toBe(4);
        controller.stop();
    });
});
