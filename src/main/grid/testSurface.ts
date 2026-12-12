/**
 * A grid for end-to-end tests: with `NODE_ENV=test`, the session is reachable
 * from Playwright's `electronApp.evaluate` as `globalThis.__shorelineGrid`,
 * which plays gestures as a grid's presses would.
 */
import type { GridSession } from './session';

export type TestGrid = Pick<
    GridSession,
    'gesture' | 'select' | 'selected' | 'stepsOf' | 'tabIds'
>;

export function installTestSurface(session: GridSession): void {
    if (process.env.NODE_ENV === 'test') {
        (globalThis as { __shorelineGrid?: TestGrid }).__shorelineGrid =
            session;
    }
}
