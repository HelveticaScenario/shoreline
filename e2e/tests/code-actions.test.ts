/**
 * E2E tests for code actions that change the patch: each is one undo step,
 * and leaves the cursor where the user goes on from.
 */

import { test, expect, openUntitledBuffer } from '../fixtures';
import {
    actionTitles,
    patchText,
    pickAction,
    runPatch,
    setPatch,
    trigger,
} from '../patchEditor';

const REFACTOR = 'editor.action.refactor';
const QUICK_FIX = 'editor.action.quickFix';

test.describe('code actions', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
    });

    test('extracting a constant goes straight into naming it', async ({
        window,
    }) => {
        const patch = "lead: $saw($sine('2hz')).amp(2)";
        await setPatch(window, patch.replace('$sine', '|$$sine'));
        await window.evaluate(() => {
            const ed = window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
            const { lineNumber, column } = ed.getPosition()!;
            ed.setSelection({
                endColumn: column + "$sine('2hz')".length,
                endLineNumber: lineNumber,
                startColumn: column,
                startLineNumber: lineNumber,
            });
        });
        await pickAction(window, REFACTOR, 'Extract to constant');
        const input = window.locator('.rename-box .rename-input');
        await expect(input).toBeVisible({ timeout: 20_000 });
        await expect(input).toHaveValue('extracted');
        const extracted = await patchText(window);
        expect(extracted.match(/extracted/g)).toHaveLength(2);

        await input.fill('wobble');
        await input.press('Enter');
        await expect
            .poll(() => patchText(window))
            .toBe(extracted.replaceAll('extracted', 'wobble'));
        expect(await runPatch(window)).toEqual([]);

        // The rename is one step and the extraction is another.
        await trigger(window, 'undo');
        expect(await patchText(window)).toBe(extracted);
        await trigger(window, 'undo');
        expect(await patchText(window)).toBe(patch);
    });

    test('a number becomes a slider, with the cursor after it', async ({
        window,
    }) => {
        const patch = "lead: $lpf($noise('white'), 'c4', 2.5)";
        await setPatch(window, patch.replace('2.5', '2.|5'));
        await pickAction(window, QUICK_FIX, "Wrap 'resonance' in $slider");
        await expect
            .poll(() => patchText(window))
            .toContain('$slider(`resonance`, 2.5, 0, 5)');
        const text = await patchText(window);
        await expect
            .poll(() =>
                window.evaluate(() => window.__TEST_API__!.getCursorOffset()),
            )
            .toBe(text.indexOf('0, 5)') + '0, 5)'.length);
        expect(await runPatch(window)).toEqual([]);

        await trigger(window, 'undo');
        expect(await patchText(window)).toBe(patch);
    });

    test('inlining a name puts its value in every place', async ({
        window,
    }) => {
        const patch = 'const wet = 2\nlead: $saw(`c3`).amp(wet).mul(wet)';
        await setPatch(window, patch.replace('wet', 'w|et'));
        await pickAction(window, REFACTOR, "Inline variable 'wet'");
        await expect
            .poll(() => patchText(window))
            .toBe('lead: $saw(`c3`).amp(2).mul(2)');
        await trigger(window, 'undo');
        expect(await patchText(window)).toBe(patch);
    });

    test('an action for text that has changed does nothing', async ({
        window,
    }) => {
        await setPatch(window, "lead: $lpf($noise('white'), 'c4', 2.|5)");
        const title = "Wrap 'resonance' in $slider";
        await actionTitles(window, QUICK_FIX, title);
        await window.evaluate(() => {
            window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!
                .getModel()!
                .applyEdits([
                    {
                        range: {
                            endColumn: 1,
                            endLineNumber: 1,
                            startColumn: 1,
                            startLineNumber: 1,
                        },
                        text: '// first\n',
                    },
                ]);
        });
        await window
            .locator('.action-widget .monaco-list-row')
            .filter({ hasText: title })
            .first()
            .dispatchEvent('click');
        await expect(
            window.locator('.monaco-editor-overlaymessage'),
        ).toContainText('The code changed');
        expect(await patchText(window)).toBe(
            "// first\nlead: $lpf($noise('white'), 'c4', 2.5)",
        );
    });
});
