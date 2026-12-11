import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { gridLayout } from '../../../shared/grid/layout';
import { execPatch } from '../../dsl/__tests__/patchQueries';
import { GridController } from '../controller';
import { GridSession } from '../session';
import type { GridSurface } from '../surface';

/** A grid that records each frame and plays presses as `press` gives them. */
function fakeSurface(cols = 16, rows = 8, varibright = true) {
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
        varibright,
    };
    return {
        frames,
        listening: () => onKey !== null,
        level: (x: number, y: number) => frames.at(-1)![y * cols + x],
        stopped: () => stopped,
        surface,
        tap: (x: number, y: number) => {
            onKey!(x, y, true);
            onKey!(x, y, false);
        },
    };
}

/** A controller over a session playing `patch`, its playheads at `at`. */
function harness(patch: string) {
    const steps: [string, string][] = [];
    const undos: string[] = [];
    const session = new GridSession({
        moduleParams: () => ({}),
        sendSelected: () => {},
        sendSteps: (id, text) => steps.push([id, text]),
        setModuleParam: () => {},
        updates: () => ({ applied: 0, cancelled: 0 }),
    });
    session.patchSubmitted(execPatch(patch), 1, false);
    const at = { positions: [] as number[] };
    const controller = new GridController({
        positions: (ids) => ids.map((_, t) => at.positions[t] ?? NaN),
        session,
        undo: (id) => undos.push(id),
    });
    return { at, controller, session, steps, undos };
}

const TWO_GRIDS =
    "a: $sine($grid('c3 - - -', { stepsPerCycle: 4 }))\nb: $sine($grid('e3 - - -', { stepsPerCycle: 4 }))";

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
        expect(steps).toEqual([['$grid-1', 'c3 - c3 -']]);
        grid.tap(1, gridLayout(16, 8).tabRow);
        expect(session.selected).toBe('$grid-2');
        controller.stop();
    });

    test('undo undoes the selected grid’s steps', () => {
        const { controller, undos } = harness(TWO_GRIDS);
        const grid = fakeSurface();
        controller.setSurface(grid.surface);
        const { controlRow, controls } = gridLayout(16, 8);
        grid.tap(controls[0].indexOf('undo'), controlRow);
        expect(undos).toEqual(['$grid-1']);
        controller.stop();
    });

    test('a frame draws a level per key', () => {
        const { controller } = harness(TWO_GRIDS);
        for (const [cols, rows] of [
            [8, 8],
            [16, 8],
            [16, 16],
        ]) {
            const grid = fakeSurface(cols, rows);
            controller.setSurface(grid.surface);
            controller.frame();
            expect(grid.frames.at(-1)).toHaveLength(cols * rows);
            // The first step plays c3.
            expect(grid.level(0, 0)).toBeGreaterThan(grid.level(1, 0));
        }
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
        const { tabRow } = gridLayout(16, 8);
        controller.setSurface(grid.surface);
        at.positions = [0.5, 0];
        vi.advanceTimersByTime(16);
        expect(grid.level(2, 0)).toBe(15);
        expect(grid.level(0, tabRow)).toBe(15);
        expect(grid.level(1, tabRow)).toBe(9);
        vi.advanceTimersByTime(112);
        expect(grid.level(1, tabRow)).toBe(4);
        controller.stop();
    });

    test('a grid with on/off lights blinks nothing it doesn’t flash', () => {
        const { controller } = harness(TWO_GRIDS);
        const grid = fakeSurface(16, 8, false);
        controller.setSurface(grid.surface);
        controller.frame();
        expect(new Set(grid.frames.at(-1))).toEqual(new Set([0, 15]));
        controller.stop();
    });
});
