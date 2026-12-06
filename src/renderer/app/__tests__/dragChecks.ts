import { expect, vi } from 'vitest';

vi.mock('../../../lang/parser', { spy: true });

import { parseShoreline } from '@shoreline/lang';
import type { realTextModel } from './realTextModel';

/** The parser, spied on. A test imports this module before the code it checks. */
export const parse = vi.mocked(parseShoreline);

/** How many steps a checked drag takes. */
export const DRAG_STEPS = 5;

/**
 * Checks a drag that moves literals: `step` makes one step, and each must leave
 * the document holding `codeAt(i)`, reading the code once at most over the
 * whole drag. One undo must then take
 * the drag back and leave the typing before and after it alone.
 */
export function checkLiteralDrag(
    { model, redo, text, type, undo }: ReturnType<typeof realTextModel>,
    step: (i: number) => void,
    codeAt: (i: number) => string,
    release: () => void,
): void {
    type(model.getValueLength(), '// before');
    const start = text();

    const readsAfter: number[] = [];
    parse.mockClear();
    for (let i = 0; i < DRAG_STEPS; i++) {
        step(i);
        expect(text()).toBe(`${codeAt(i)}// before`);
        readsAfter.push(parse.mock.calls.length);
    }
    release();
    expect(readsAfter.at(-1)).toBe(readsAfter[0]);

    const dragged = text();
    expect(dragged).toBe(`${codeAt(DRAG_STEPS - 1)}// before`);
    type(0, ' ');
    undo();
    expect(text()).toBe(dragged);
    undo();
    expect(text()).toBe(start);
    redo();
    expect(text()).toBe(dragged);
    undo();
    undo();
    expect(text()).toBe(start.slice(0, -'// before'.length));
}
