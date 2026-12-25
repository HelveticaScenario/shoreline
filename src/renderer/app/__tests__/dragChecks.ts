import { expect, vi } from 'vitest';

vi.mock('../../../lang/parser', { spy: true });

import { parseShoreline } from '@shoreline/lang';
import type { BoundTextModel } from '../../session/__tests__/boundTextModel';

/** The parser, spied on. A test imports this module before the code it checks. */
export const parse = vi.mocked(parseShoreline);

/** How many steps a checked drag takes. */
export const DRAG_STEPS = 5;

/**
 * Checks a drag that moves literals: `step` makes one step, and each must leave
 * the model showing `codeAt(i)` and the buffer's doc unchanged, reading the
 * code once at most over the whole drag. The release puts the last step in the
 * doc, and one undo takes the drag back, leaving the typing before and after it.
 */
export function checkLiteralDrag(
    { docText, model, redo, text, type, undo }: BoundTextModel,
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
        expect(docText()).toBe(start);
        readsAfter.push(parse.mock.calls.length);
    }
    release();
    expect(readsAfter.at(-1)).toBe(readsAfter[0]);

    const dragged = text();
    expect(dragged).toBe(`${codeAt(DRAG_STEPS - 1)}// before`);
    expect(docText()).toBe(dragged);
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
