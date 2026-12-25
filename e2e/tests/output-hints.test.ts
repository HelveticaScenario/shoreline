/**
 * E2E tests for output-resolution inlay hints: the editor names the output a
 * multi-output module stands for at each place it is used.
 */

import type { Page } from '@playwright/test';
import { test, expect, openUntitledBuffer } from '../fixtures';

/**
 * The editor's rendered lines, inlay hints included, with Monaco's
 * non-breaking spaces normalised.
 */
async function renderedText(window: Page): Promise<string> {
    return window.evaluate(() =>
        [...document.querySelectorAll('.monaco-editor .view-line')]
            .map((line) => ({
                text: (line.textContent ?? '').replace(/ /g, ' '),
                top: (line as HTMLElement).offsetTop,
            }))
            .sort((a, b) => a.top - b.top)
            .map((line) => line.text)
            .join('\n'),
    );
}

async function setSource(window: Page, source: string): Promise<void> {
    await window.evaluate(
        (value) => window.__TEST_API__!.setEditorValue(value),
        source,
    );
}

test.describe('output resolution hints', () => {
    test.beforeEach(async ({ window }) => {
        await openUntitledBuffer(window);
        // The language server hints once it is ready. A source set before
        // then may never be hinted, so this one is set until it is.
        await expect
            .poll(
                async () => {
                    await setSource(window, `out: $('0*8').perc()`);
                    return renderedText(window);
                },
                { timeout: 30_000 },
            )
            .toContain(`out: $('0*8')._trig.perc()`);
    });

    test('a sequencer shows the output each input takes, before the patch runs', async ({
        window,
    }) => {
        await setSource(
            window,
            `const seq = $('c e g')\nout: $saw(seq).amp($perc(seq))`,
        );
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain('out: $saw(seq._cv).amp($perc(seq._trig))');
    });

    test('a chain shows the hint after its receiver', async ({ window }) => {
        await setSource(window, `out: $('0*8').perc()`);
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain(`out: $('0*8')._trig.perc()`);
    });

    test('an array built in a loop shows hints before the patch runs', async ({
        window,
    }) => {
        await setSource(
            window,
            `const seqs = []\nfor (let i = 0; i < 5; i++) {\n    seqs.push($('c e g'))\n}\nout: $sine(seqs).amp($perc(seqs))`,
        );
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain('out: $sine(seqs._cv).amp($perc(seqs._trig))');
    });

    test('an untyped helper parameter is hinted once the patch has run', async ({
        window,
    }) => {
        const source = `function voice(s) {\n    return $saw(s).amp($perc(s))\n}\nout: voice($('c e g'))\nclick: $perc($('c'))`;
        await setSource(window, source);
        // Nothing can be known about `s` until the patch runs, though the
        // editor has hinted the rest of the patch.
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain(`click: $perc($('c')._trig)`);
        expect(await renderedText(window)).toContain(
            'return $saw(s).amp($perc(s))',
        );

        await window.evaluate(() => window.__TEST_API__!.executePatch());
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain('return $saw(s._cv).amp($perc(s._trig))');

        // The hints follow the code when a line is added above it.
        await window.evaluate(() => {
            const monaco = (
                window as unknown as {
                    monaco: typeof import('monaco-editor');
                }
            ).monaco;
            const patchEditor = monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
            patchEditor.executeEdits('test', [
                { range: new monaco.Range(1, 1, 1, 1), text: '// a voice\n' },
            ]);
        });
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toMatch(
                /^\/\/ a voice\nfunction voice\(s\) \{\n {4}return \$saw\(s\._cv\)\.amp\(\$perc\(s\._trig\)\)$/m,
            );
    });

    test('every kind of pattern is hinted as the sequencer it plays through', async ({
        window,
    }) => {
        const patterns = [
            `$('0 2').scale('c(maj)')`,
            `$('0 2').scale('c(maj)').trans('1')`,
            `$arrange([2, $('c')], [1, $('e')])`,
            `$('c e').fast(2)`,
            `$('c e').slow(2)`,
            `$('c e').struct('x ~ x x')`,
            `$('c').beat('0,7', 16)`,
            `$('c e').glide(0.1)`,
        ];
        await setSource(
            window,
            patterns.map((pattern) => `out: $perc(${pattern})`).join('\n'),
        );
        for (const pattern of patterns) {
            await expect
                .poll(() => renderedText(window), { timeout: 20_000 })
                .toContain(`out: $perc(${pattern}._trig)`);
        }
    });

    test('a module, and a pattern passed to $cycle, are hinted alike', async ({
        window,
    }) => {
        await setSource(
            window,
            `const seq = $cycle($('c e g'))\nout: $adsr(seq)\nout2: $perc($clock)`,
        );
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain(`out: $adsr(seq._gate)`);
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toMatch(/out2: \$perc\(\$clock\._\w+\)/);
        // The pattern is `$cycle`'s pattern here, not a signal.
        expect(await renderedText(window)).toContain(
            `const seq = $cycle($('c e g'))`,
        );
    });

    test('a named output shows no hint', async ({ window }) => {
        await setSource(
            window,
            `const seq = $('c e g')\nout: $saw(seq).amp($perc(seq._gate))`,
        );
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain('out: $saw(seq._cv).amp($perc(seq._gate))');
    });

    test('double-clicking a hint writes the output into the code', async ({
        window,
    }) => {
        await setSource(window, `const seq = $('c e g')\nout: $perc(seq)`);
        await expect
            .poll(() => renderedText(window), { timeout: 20_000 })
            .toContain('out: $perc(seq._trig)');
        await window
            .locator('.monaco-editor .view-line span', { hasText: /^\._trig$/ })
            .first()
            .dblclick();
        await expect
            .poll(
                () =>
                    window.evaluate(() =>
                        window.__TEST_API__!.getEditorValue(),
                    ),
                { timeout: 10_000 },
            )
            .toContain('out: $perc(seq._trig)');
        // The written output runs as that output.
        await window.evaluate(() => window.__TEST_API__!.executePatch());
        expect(
            await window.evaluate(
                () => window.__TEST_API__!.getLastPatchResult().success,
            ),
        ).toBe(true);
    });
});
