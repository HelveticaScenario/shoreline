/**
 * E2E tests for `$grid`'s write path: presses from the test grid surface are
 * heard at once and written into the patch, which does not run.
 */
import type { ElectronApplication, Page } from '@playwright/test';

import type { GridGesture } from '../../src/main/grid/session';
import type { TestGrid } from '../../src/main/grid/testSurface';
import { expect, openUntitledBuffer, test } from '../fixtures';
import { patchText, runPatch, trigger } from '../patchEditor';

/** Plays `gesture` on the test grid's selected `$grid`. */
async function press(
    app: ElectronApplication,
    gesture: GridGesture,
): Promise<void> {
    await app.evaluate((_electron, g) => {
        (
            globalThis as unknown as { __shorelineGrid: TestGrid }
        ).__shorelineGrid.gesture(g);
    }, gesture);
}

function tabs(app: ElectronApplication): Promise<string[]> {
    return app.evaluate(
        () =>
            (globalThis as unknown as { __shorelineGrid: TestGrid })
                .__shorelineGrid.tabIds,
    );
}

function heard(app: ElectronApplication): Promise<string | undefined> {
    return app.evaluate(() =>
        (
            globalThis as unknown as { __shorelineGrid: TestGrid }
        ).__shorelineGrid.stepsOf('$grid-1'),
    );
}

async function runCode(window: Page, code: string): Promise<void> {
    await openUntitledBuffer(window);
    await window.evaluate((c) => window.__TEST_API__!.setEditorValue(c), code);
    expect(await runPatch(window)).toEqual([]);
}

/** Whether the patch runs from now on: the function it returns says if it has. */
async function countRuns(window: Page): Promise<() => Promise<boolean>> {
    const before = await window.evaluateHandle(() =>
        window.__TEST_API__!.getLastPatchResult(),
    );
    return () =>
        before.evaluate(
            (last) => window.__TEST_API__!.getLastPatchResult() !== last,
        );
}

test.describe('$grid', () => {
    test('a press writes only the steps string, and does not run the patch', async ({
        electronApp,
        window,
    }) => {
        await runCode(window, "a: $sine($grid('<c3 - - ->*16'))");
        await expect.poll(() => tabs(electronApp)).toEqual(['$grid-1']);
        const ran = await countRuns(window);
        // Edits the patch hasn't run yet: one elsewhere, one by hand in the
        // steps, which the grid overwrites.
        await window.evaluate(() => {
            const model = window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
                .getModel()!;
            const at = (offset: number) => {
                const p = model.getPositionAt(offset);
                return {
                    endColumn: p.column,
                    endLineNumber: p.lineNumber,
                    startColumn: p.column,
                    startLineNumber: p.lineNumber,
                };
            };
            model.pushEditOperations(
                null,
                [
                    {
                        range: { ...at(20), endColumn: at(21).endColumn },
                        text: 'e3',
                    },
                    { range: at(0), text: '// edited\n' },
                ],
                () => null,
            );
        });
        await press(electronApp, { notes: ['g3'], steps: [3], type: 'notes' });
        await expect
            .poll(() => patchText(window))
            .toBe("// edited\na: $sine($grid('<c3 - - g3>*16'))");
        expect(await ran()).toBe(false);
    });

    test('an empty $grid gains a string, and undo takes it back', async ({
        electronApp,
        window,
    }) => {
        await runCode(
            window,
            "const d = $grid('', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        await expect.poll(() => tabs(electronApp)).toEqual(['$grid-1']);
        await press(electronApp, { lane: 0, step: 0, type: 'toggle' });
        await expect
            .poll(() => patchText(window))
            .toContain("$grid('<bd - - - - - - - - - - - - - - ->*16'");
        await trigger(window, 'undo');
        await expect
            .poll(() => patchText(window))
            .toContain("$grid('', { mode: 'kit' })");
        // The session plays from the reverted steps.
        await press(electronApp, { lane: 1, step: 1, type: 'toggle' });
        await expect
            .poll(() => patchText(window))
            .toContain("$grid('<- sd - - - - - - - - - - - - - ->*16'");
    });

    test('undoing steps written by hand and never run plays nothing', async ({
        electronApp,
        window,
    }) => {
        await runCode(window, "a: $sine($grid('<c3 ->*16'))");
        await expect.poll(() => tabs(electronApp)).toEqual(['$grid-1']);
        await window.evaluate(() => {
            const model = window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
                .getModel()!;
            const note = model.getPositionAt(17);
            for (const text of ['g3', 'a3']) {
                model.pushStackElement();
                model.pushEditOperations(
                    null,
                    [
                        {
                            range: {
                                endColumn: note.column + 2,
                                endLineNumber: note.lineNumber,
                                startColumn: note.column,
                                startLineNumber: note.lineNumber,
                            },
                            text,
                        },
                    ],
                    () => null,
                );
            }
            model.pushStackElement();
        });
        await expect
            .poll(() => patchText(window))
            .toBe("a: $sine($grid('<a3 ->*16'))");
        await trigger(window, 'undo');
        await expect
            .poll(() => patchText(window))
            .toBe("a: $sine($grid('<g3 ->*16'))");
        // Long enough for an undo the session is told of to reach it.
        await window.waitForTimeout(300);
        expect(await heard(electronApp)).toBe('<c3 ->*16');
    });

    test('a new key writes the scale, and undo takes it back', async ({
        electronApp,
        window,
    }) => {
        await runCode(window, "a: $sine($grid('<c4 - e4 ->*16'))");
        await expect.poll(() => tabs(electronApp)).toEqual(['$grid-1']);
        await press(electronApp, { inKey: true, type: 'key' });
        await expect
            .poll(() => patchText(window))
            .toBe("a: $sine($grid('<0 - 2 ->*16', { scale: 'c(major)' }))");
        await press(electronApp, { root: 2, scale: 'dorian', type: 'key' });
        await expect
            .poll(() => patchText(window))
            .toBe("a: $sine($grid('<0 - 2 ->*16', { scale: 'd(dorian)' }))");
        await trigger(window, 'undo');
        await expect
            .poll(() => patchText(window))
            .toBe("a: $sine($grid('<0 - 2 ->*16', { scale: 'c(major)' }))");
    });

    test('$grid() gains a template literal', async ({
        electronApp,
        window,
    }) => {
        await runCode(window, 'a: $sine($grid())');
        await expect.poll(() => tabs(electronApp)).toEqual(['$grid-1']);
        await press(electronApp, { step: 0, type: 'toggle' });
        await expect
            .poll(() => patchText(window))
            .toBe('a: $sine($grid(`<c3 - - - - - - - - - - - - - - ->*16`))');
    });
});
