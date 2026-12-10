/**
 * A grid for end-to-end tests: with `NODE_ENV=test`, the session is reachable
 * from Playwright's `electronApp.evaluate` as `globalThis.__shorelineGrid`,
 * which plays gestures as a grid's presses would.
 */
import type { GridGesture, GridSession } from './session';

export interface TestGrid {
    gesture(gesture: GridGesture): void;
    select(moduleId: string): void;
    readonly selected: string | null;
    readonly tabIds: string[];
}

export function installTestSurface(session: GridSession): void {
    if (process.env.NODE_ENV !== 'test') {
        return;
    }
    const grid: TestGrid = {
        gesture: (gesture) => session.gesture(gesture),
        select: (moduleId) => session.select(moduleId),
        get selected() {
            return session.selected;
        },
        get tabIds() {
            return session.tabIds;
        },
    };
    (globalThis as { __shorelineGrid?: TestGrid }).__shorelineGrid = grid;
}
