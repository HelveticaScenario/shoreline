import { describe, expect, test } from 'vitest';
import type { PrettierConfig } from '../../shared/ipcTypes';
import {
    addFix,
    apply,
    fixesAt,
    sliderBeforeCursor,
    textToCursor,
    wrapFix,
    type OfferedFix,
} from './controlFixHarness';
import { formatDsl } from './formatDsl';
import { startClient } from './sharedClient';

startClient();

describe('layout', () => {
    /** The fix that adds a slider for `param` at `|`. */
    async function added(
        marked: string,
        param: string,
        settings: PrettierConfig = {},
    ): Promise<OfferedFix> {
        const { fixes } = await fixesAt(marked, {
            printWidth: 80,
            semi: true,
            ...settings,
        });
        return addFix(fixes, param);
    }

    test('the edited statement matches Format Document', async () => {
        const fix = await added(
            `$pulse('a3', {\n  width: 2,\n  sync: 4|\n}).track();`,
            'pwm',
        );
        expect(await apply(fix)).toBe(
            `$pulse('a3', {\n  width: 2,\n  sync: 4,\n  pwm: $slider('pwm', 0, -5, 5),\n}).track();`,
        );
    });

    test('the caret lands just past the inserted control', async () => {
        const fix = await added(
            `$pulse('a3', { width: 2.5| }).track();`,
            'phaseOffset',
            { printWidth: 40 },
        );
        expect((await sliderBeforeCursor(fix)).replace(/\s/g, '')).toBe(
            `$slider('phaseOffset',0,0,1,)`,
        );
    });

    test('CRLF sources keep CRLF and an exact caret', async () => {
        const fix = await added(
            `$pulse('a3', {\r\n  width: 2 // note|\r\n}).track();\r\n`,
            'pwm',
        );
        expect(await apply(fix)).toBe(
            `$pulse('a3', {\r\n  width: 2, // note\r\n  pwm: $slider('pwm', 0, -5, 5),\r\n}).track();\r\n`,
        );
        expect(await sliderBeforeCursor(fix)).toBe(`$slider('pwm', 0, -5, 5)`);
    });

    test('a statement with a syntax error is not formatted', async () => {
        const text = `$pulse('a3', { width: 2.5| }).track(\n$noise('white').track();`;
        const fix = await added(text, 'pwm');
        expect(await apply(fix)).toBe(
            text.replace('|', `, pwm: $slider('pwm', 0, -5, 5)`),
        );
        expect(await textToCursor(fix)).toBe(
            `$pulse('a3', { width: 2.5, pwm: $slider('pwm', 0, -5, 5)`,
        );
    });
});

describe('long statements', () => {
    const items = (n: number) =>
        Array.from(
            { length: n },
            (_, i) => `$saw('c${i % 6}', { shape: 1 }).lpf('${i + 1}00hz', 1)`,
        );
    const list = (item: string) =>
        `out: $mix([\n  ${[...items(9), item, ...items(9)].join(',\n  ')},\n]).out()\n`;

    const one = (item: string) =>
        `out: $mix([${[...items(9), item, ...items(9)].join(', ')}])`;

    test('only the item of a list changes, as Format Document prints it', async () => {
        const marked = list(`$comp($pulse('2hz')|)`);
        const { fixes } = await fixesAt(marked, {});
        const lines = marked.replace('|', '').split('\n');
        for (const fix of fixes) {
            const out = await apply(fix);
            expect(out).toBe(await formatDsl(out));
            const after = out.split('\n');
            expect(after.slice(0, 10)).toEqual(lines.slice(0, 10));
            expect(after.slice(-11)).toEqual(lines.slice(-11));
            expect(await sliderBeforeCursor(fix)).toMatch(/\)$/);
        }
        expect(fixes.length).toBeGreaterThan(5);
    });

    test('the item is formatted whole', async () => {
        const { fixes } = await fixesAt(
            list(`$comp( $saw('c2') ,{ ratio: 2| })`),
            { printWidth: 70 },
        );
        expect(await apply(addFix(fixes, 'mix'))).toBe(
            list(
                `$comp($saw('c2'), { ratio: 2, mix: $slider('mix', 5, 0, 5) })`,
            ),
        );
    });

    test('an item leaves room for its comma', async () => {
        const marked = list(`$pulse('a3', { width: |2, sync: 1 })`);
        const item = `$pulse('a3', { width: $slider('width', 2, 0, 5), sync: 1 })`;
        const printWidth = `  ${item},`.length;
        const fits = await fixesAt(marked, { printWidth });
        expect(await apply(wrapFix(fits.fixes))).toBe(list(item));
        const tooLong = await fixesAt(marked, { printWidth: printWidth - 1 });
        expect(await apply(wrapFix(tooLong.fixes))).toBe(
            list(
                `$pulse('a3', {\n    width: $slider('width', 2, 0, 5),\n    sync: 1,\n  })`,
            ),
        );
    });

    test('the expression formatted has a line to itself', async () => {
        const { fixes } = await fixesAt(
            list(`$comp( $adsr(0 ,{ attack: |1 }) )`),
            { semi: true },
        );
        expect(await apply(wrapFix(fixes))).toBe(
            list(`$comp($adsr(0, { attack: $slider('attack', 1, 0, 10) }))`),
        );
    });

    test('an expression far to the right stays as it is', async () => {
        const patch = (value: string) =>
            `out: $mix([$saw('c0', { shape: 1 }), $adsr( 0,{ attack: ${value} }),\n  ${items(18).join(',\n  ')},\n])\n`;
        const { fixes } = await fixesAt(patch('|1'), {});
        expect(await apply(wrapFix(fixes))).toBe(
            patch(`$slider('attack', 1, 0, 10)`),
        );
    });

    test('a list on one line keeps its line', async () => {
        const { fixes } = await fixesAt(one(`$adsr(0, { attack: |1 })`), {
            printWidth: 100,
        });
        expect(await apply(addFix(fixes, 'decay'))).toContain(
            `$adsr(0, {\n  attack: 1,\n  decay: `,
        );
    });

    test('a nested statement is formatted alone', async () => {
        const { fixes } = await fixesAt(
            `function f() {\n${items(30)
                .map((item) => `  ${item}\n`)
                .join('')}  $pulse( 'a3', { width: |2 })\n}`,
            {},
        );
        expect(await apply(wrapFix(fixes))).toContain(
            `\n  $pulse('a3', { width: $slider('width', 2, 0, 5) })\n}`,
        );
    });
});
