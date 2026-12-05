import { describe, expect, test } from 'vitest';
import { apply, fixesAt, wrapFix, wrapped } from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('labels', () => {
    test('dedupes against existing $slider labels', async () => {
        const { fixes } = await fixesAt(
            `const s = $slider('width', 1, 0, 5);\n` +
                `$pulse('a3', { width: 2.|5, pwm: s }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `const s = $slider('width', 1, 0, 5);\n$pulse('a3', { width: $slider('width 2', 2.5, 0, 5), pwm: s }).track();`,
        );
    });

    test('dedupes against ungrouped buttons too', async () => {
        const { fixes } = await fixesAt(
            `const b = $btn('width');\n$pulse('a3', { width: 2.|5, restart: b }).track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `const b = $btn('width');\n$pulse('a3', { width: $slider('width 2', 2.5, 0, 5), restart: b }).track();`,
        );
    });

    test('labels inside a group do not force dedupe', async () => {
        const { fixes } = await fixesAt(
            `const g = $cGroup('G');\nconst a = $slider('width', 1, 0, 5, g);\n` +
                `$pulse('a3', { width: 2.|5, pwm: a }).track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `const g = $cGroup('G');\nconst a = $slider('width', 1, 0, 5, g);\n$pulse('a3', { width: $slider('width', 2.5, 0, 5), pwm: a }).track();`,
        );
    });

    test('commented-out sliders do not force dedupe', async () => {
        const { fixes } = await fixesAt(
            `// $slider('width', 1, 0, 5)\n` +
                `$pulse('a3', { width: 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `// $slider('width', 1, 0, 5)\n$pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
    });

    test('a name := gives is the label', async () => {
        expect(await wrapped(`$saw(root := $c('|c3'))`)).toBe(
            `$saw(root := $slider('root', 'c3', 'c1', 'c5'))`,
        );
    });
});
