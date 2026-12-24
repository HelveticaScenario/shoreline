/** Typing with structural editing on, in the real editor. */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from './fixtures';
import { patchText, runPatch, setPatch, trigger } from './patchEditor';

/** The patch, with `|` at the caret. */
function shown(window: Page): Promise<string> {
    return window.evaluate(() => {
        const ed = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
        const text = ed.getValue();
        const at = ed.getModel()!.getOffsetAt(ed.getPosition());
        return `${text.slice(0, at)}|${text.slice(at)}`;
    });
}

/** Presses each key, checking what the patch shows after some of them. */
async function type(window: Page, steps: [string, string][]): Promise<void> {
    for (const [keys, expected] of steps) {
        await window.keyboard.type(keys);
        await expect.poll(() => shown(window)).toBe(expected);
    }
}

test.beforeEach(async ({ window }) => {
    await openUntitledBuffer(window);
    await window.evaluate(() =>
        window.electronAPI.config.write({ structuralEditing: true }),
    );
    // The editor closes brackets by itself until the setting reaches it.
    await expect
        .poll(() =>
            window.evaluate(() => {
                const { editor } = window.monaco;
                const id = editor.EditorOption.autoClosingBrackets;
                return editor
                    .getEditors()
                    .find((e) => e.getModel()?.getLanguageId() === 'typescript')
                    ?.getOption(id);
            }),
        )
        .toBe('never');
});

test('typing leaves a patch that parses at every key', async ({ window }) => {
    await setPatch(window, '|');
    await type(window, [
        ['bass:', 'bass:|_'],
        [' $saw(', 'bass: $saw(|)'],
        ["'c2", "bass: $saw('c2|')"],
        ["')", "bass: $saw('c2')|"],
        ['.', "bass: $saw('c2').|_"],
    ]);
    await expect(window.locator('.shoreline-hole').first()).toBeVisible();
    await window.keyboard.press('Backspace');
    await expect.poll(() => shown(window)).toBe("bass: $saw('c2')|");
});

test('suggestions open at a hole and fill it', async ({ window }) => {
    await setPatch(window, 'bass: $saw(1)|');
    await window.keyboard.type('.lpf');
    const widget = window.locator('.suggest-widget.visible');
    await expect(widget.getByText('lpf').first()).toBeVisible({
        timeout: 20_000,
    });
    await window.keyboard.press('Tab');
    await expect
        .poll(() => patchText(window))
        .toMatch(/^bass: \$saw\(1\)\.lpf/);
    expect(await patchText(window)).not.toContain('_');
});

test('what nothing completes stays and is marked, until it parses', async ({
    window,
}) => {
    const unreadable = window.locator('.shoreline-unreadable');
    await setPatch(window, 'a: 1 +| 2\nb: $sine(2)');
    await window.keyboard.press('Backspace');
    await expect.poll(() => shown(window)).toBe('a: 1 | 2\nb: $sine(2)');
    await expect(unreadable).toHaveText('2');
    await window.keyboard.type('*');
    await expect.poll(() => shown(window)).toBe('a: 1 *| 2\nb: $sine(2)');
    await expect(unreadable).toHaveCount(0);
});

test('a paste that would leave code that cannot be read is taken back', async ({
    window,
}) => {
    await setPatch(window, 'a: $saw(1|)');
    await window.evaluate(() => navigator.clipboard.writeText('2 3'));
    await window.keyboard.press('ControlOrMeta+v');
    await expect(window.locator('.monaco-editor-overlaymessage')).toBeVisible();
    expect(await shown(window)).toBe('a: $saw(1|)');
});

test('comments and brackets go around the code beside them', async ({
    window,
}) => {
    await setPatch(window, 'a: $saw(1|)');
    await type(window, [[' // hi', 'a: $saw(1 // hi|\n)']]);
    await setPatch(window, 'a: |$saw(1)');
    await type(window, [['$lpf(', 'a: $lpf(|$saw(1))']]);
    await setPatch(window, 'a: 1 + $saw(1)|');
    for (let i = 0; i < 7; i += 1) {
        await window.keyboard.press('Backspace');
    }
    await expect.poll(() => shown(window)).toBe('a: 1 + |_');
});

test('undo takes a key and what completed it back together', async ({
    window,
}) => {
    await setPatch(window, 'a: $saw(1)|');
    await window.waitForTimeout(700);
    await window.keyboard.type('.');
    await expect.poll(() => patchText(window)).toBe('a: $saw(1)._');
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => patchText(window)).toBe('a: $saw(1)');
});

test('several carets are completed alike', async ({ window }) => {
    await setPatch(window, 'a: $saw|\nb: $saw');
    await trigger(window, 'editor.action.insertCursorBelow');
    await window.keyboard.type('(1');
    await expect.poll(() => patchText(window)).toBe('a: $saw(1)\nb: $saw(1)');
});

test('an update waits until nothing is still to be written', async ({
    window,
}) => {
    await setPatch(window, 'a: $saw(|_)');
    await window.evaluate(() => window.__TEST_API__!.executePatch());
    const error = window.locator('.error-message');
    await expect(error).toContainText('Still to be written');
    await window.keyboard.type('1');
    expect(await runPatch(window)).toEqual([]);
    await expect(error).toHaveCount(0);
});

test('hovering a hole says it is still to be written', async ({ window }) => {
    await setPatch(window, 'a: $saw(|_).amp(_)');
    const messages = () =>
        window.evaluate(() =>
            window.monaco.editor
                .getModelMarkers({})
                .map(({ message, severity }) => `${severity} ${message}`),
        );
    await expect
        .poll(messages, { timeout: 20_000 })
        .toEqual(['1 Still to be written', '1 Still to be written']);
});

test('pasting, commenting out and formatting leave the patch whole', async ({
    window,
}) => {
    await setPatch(window, "a: $saw('c2')\n    .lpf(|_)\nb: $sine(1)");
    await window.evaluate(() => navigator.clipboard.writeText('$sine(2'));
    await window.keyboard.press('ControlOrMeta+v');
    await expect
        .poll(() => patchText(window))
        .toBe("a: $saw('c2')\n    .lpf($sine(2))\nb: $sine(1)");
    await trigger(window, 'editor.action.commentLine');
    await expect
        .poll(() => patchText(window))
        .toBe("a: $saw('c2')\n    // .lpf($sine(2))\nb: $sine(1)");
    await trigger(window, 'editor.action.commentLine');
    await trigger(window, 'editor.action.formatDocument');
    await expect
        .poll(() => patchText(window))
        .toBe('a: $saw(`c2`).lpf($sine(2))\nb: $sine(1)');
});
