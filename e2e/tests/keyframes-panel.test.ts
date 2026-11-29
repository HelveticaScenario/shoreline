/**
 * E2E tests for the inline `$keyframes` editor: the panel appears under a
 * call, follows the playing patch, and a drag rewrites the code
 * as one undo step.
 */

import { test, expect, openUntitledBuffer } from '../fixtures';

const PATCH = [
    `const level = $keyframes([0, 5, 2, 0])`,
    `lead: $sine('c4').amp(level)`,
].join('\n');

test.describe('keyframes panel', () => {
    test('drags a keyframe into the code and undoes it in one step', async ({
        window,
    }) => {
        await openUntitledBuffer(window);
        await window.evaluate(
            (p) => window.__TEST_API__!.setEditorValue(p),
            PATCH,
        );
        await expect
            .poll(
                async () => {
                    await window.evaluate(() =>
                        window.__TEST_API__!.executePatch(),
                    );
                    return window.evaluate(
                        () => window.__TEST_API__!.getKeyframesPanels().length,
                    );
                },
                { timeout: 15_000 },
            )
            .toBe(1);

        const panels = () =>
            window.evaluate(() => window.__TEST_API__!.getKeyframesPanels());
        await expect.poll(async () => (await panels())[0].visible).toBe(true);
        const [panel] = await panels();
        expect(panel.keyframes.map((k) => k.value)).toEqual([0, 5, 2, 0]);
        expect(panel.keyframes.every((k) => !k.timed)).toBe(true);
        await expect
            .poll(async () => (await panels())[0].playhead, { timeout: 5000 })
            .not.toBeNull();

        // Drag the 5 V keyframe at a third of the bar down to 3 V.
        const box = (await window.locator('.keyframes-canvas').boundingBox())!;
        const left = box.x + 30;
        const right = box.x + box.width - 10;
        const top = box.y + 8;
        const bottom = box.y + box.height - 8;
        const x = left + (right - left) / 3;
        // The graph spans -7.5..7.5 V: the keyframes' -5..5 and the room
        // past them for curve handles.
        const y = (v: number) => top + ((7.5 - v) / 15) * (bottom - top);
        await window.mouse.move(x, y(5));
        await window.mouse.down();
        for (let i = 1; i <= 8; i++) {
            await window.mouse.move(x, y(5 - (2 * i) / 8));
        }
        await window.mouse.up();

        const code = () =>
            window.evaluate(() => window.__TEST_API__!.getEditorValue());
        await expect.poll(code).toContain('$keyframes([0, 3, 2, 0])');

        await window.evaluate(() => {
            const ed = (window as any).monaco.editor
                .getEditors()
                .find(
                    (e: any) => e.getModel()?.getLanguageId() === 'javascript',
                );
            ed.trigger('test', 'undo', null);
        });
        await expect.poll(code).toBe(PATCH);
    });
});
