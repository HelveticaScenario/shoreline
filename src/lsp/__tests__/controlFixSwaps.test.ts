import { describe, expect, test } from 'vitest';
import {
    apply,
    applyUnchecked,
    fixesAt,
    titled,
    wrapFix,
    wrapped,
    type OfferedFix,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

function unwrapFix(fixes: readonly OfferedFix[]): OfferedFix | undefined {
    return fixes.find(({ kind }) => kind === 'unwrap');
}

describe('a control replaces a single-value $c/$signal', () => {
    test('a note in $c becomes a note slider for the param it sets', async () => {
        const { fixes } = await fixesAt(`out: $saw($c('a|3'));`);
        expect(wrapFix(fixes).title).toBe(
            `Replace $c('a3') with a note $slider`,
        );
        expect(await wrapped(`out: $saw($c('a|3'));`)).toBe(
            `out: $saw($slider('freq', 'a3', 'a1', 'a5'));`,
        );
    });

    test('$signal is replaced the same way', async () => {
        expect(await wrapped(`out: $saw($signal('a|3'));`)).toBe(
            `out: $saw($slider('freq', 'a3', 'a1', 'a5'));`,
        );
        // A note without an octave reads as octave 4 and is kept as written.
        expect(await wrapped(`out: $saw($signal('|c'));`)).toBe(
            `out: $saw($slider('freq', 'c', 'c2', 'c6'));`,
        );
    });

    test('an option member takes its param range', async () => {
        expect(await wrapped(`out: $pulse('a3', { width: $c(2.|5) });`)).toBe(
            `out: $pulse('a3', { width: $slider('width', 2.5, 0, 5) });`,
        );
    });

    test('the cursor on the option key or the $c name counts', async () => {
        expect(
            await wrapped(`out: $pulse('a3', { wid|th: $signal(2.5) });`),
        ).toBe(`out: $pulse('a3', { width: $slider('width', 2.5, 0, 5) });`);
        expect(await wrapped(`out: $saw($|c('a3'));`)).toBe(
            `out: $saw($slider('freq', 'a3', 'a1', 'a5'));`,
        );
    });

    test('a gate param gets a toggle set from the value, or a button', async () => {
        const { fixes } = await fixesAt(`out: $adsr($c(|5));`);
        const wraps = fixes.filter((f) => f.kind === 'wrap');
        const offered = [];
        for (const fix of wraps) {
            offered.push([fix.title, await apply(fix)]);
        }
        expect(offered).toEqual([
            [
                `Replace $c(5) with $toggleBtn`,
                `out: $adsr($toggleBtn('gate', true));`,
            ],
            [`Replace $c(5) with $btn`, `out: $adsr($btn('gate'));`],
        ]);
    });

    test('a standalone call is named after its variable', async () => {
        expect(await wrapped(`const root = $signal('c|3');`)).toBe(
            `const root = $slider('root', 'c3', 'c1', 'c5');`,
        );
        expect(await wrapped(`const lvl = $c(0.|5);`)).toBe(
            `const lvl = $slider('lvl', 0.5, 0, 5);`,
        );
        expect(await wrapped(`const lvl = $signal(0.|5);`)).toBe(
            `const lvl = $slider('lvl', 0.5, 0, 5);`,
        );
    });

    test('a patch with its own $c is offered no replacement of it', async () => {
        const { fixes } = await fixesAt(
            `const $c = (x) => x * 2;\nout: $saw($c(|2));`,
        );
        expect(fixes.map(({ title }) => title)).toEqual([
            `Add slider for 'shape'`,
            `Add slider for 'sync'`,
            `Add button for 'restart'`,
            `Add slider for 'phaseOffset'`,
            'Add controls for all unset params',
        ]);
    });

    test('a slot no control drives keeps the call as it was', async () => {
        const { fixes } = await fixesAt(`out: $lpf($c(|1), '1000hz');`);
        expect(fixes.map(({ title }) => title)).toEqual([
            `Wrap 'args' in $slider`,
        ]);
        expect(await apply(fixes[0])).toBe(
            `out: $lpf($c($slider('args', 1, 0, 5)), '1000hz');`,
        );
    });

    test('the title shows the literal without spacing or comments', async () => {
        const { fixes } = await fixesAt(`out: $saw($c( 'a|3' ));`);
        expect(wrapFix(fixes).title).toBe(
            `Replace $c('a3') with a note $slider`,
        );
    });

    test.each([
        ['0.12345678901|234', '$c(0.12345678901234)'],
        ['0.123456789012|345', '$c(…)'],
    ])('the title shows up to 16 characters of %s', async (literal, shown) => {
        const { fixes } = await fixesAt(`out: $saw($c(${literal}));`);
        expect(wrapFix(fixes).title).toBe(`Replace ${shown} with $slider`);
    });

    test('a $c of several values keeps the control inside it', async () => {
        expect(await wrapped(`out: $saw($c('a|3', 'c4'));`)).toBe(
            `out: $saw($c($slider('args', 'a3', 'a1', 'a5'), 'c4'));`,
        );
    });
});

describe('a slider back to $c', () => {
    test('replaces the slider with a $c of its value as written', async () => {
        for (const [text, out] of [
            [
                `out: $saw($slider('f', 'a3', 'a1', |'a5'));`,
                `out: $saw($c('a3'));`,
            ],
            [
                `out: $pulse('a3', { width: $sli|der('w', 2.5, 0, 5) });`,
                `out: $pulse('a3', { width: $c(2.5) });`,
            ],
            [
                `const g = $cGroup('g');\nout: $sine($slider('p', '440hz', '110hz', '1760hz', g)|);`,
                `const g = $cGroup('g');\nout: $sine($c('440hz'));`,
            ],
        ]) {
            const { fixes } = await fixesAt(text);
            const fix = unwrapFix(fixes)!;
            expect(await apply(fix)).toBe(out);
        }
        const { fixes } = await fixesAt(
            `out: $saw($slider('f', 'a3', 'a1', |'a5'));`,
        );
        expect(unwrapFix(fixes)!.title).toBe(`Replace $slider with $c('a3')`);
    });

    test.each([
        ['pic: $v.osc(4).track({ zoom: ', ' });'],
        ['pic: $v.osc(4);\n$v.setMainOpacity(', ');'],
    ])('leaves the number alone in %j', async (before, after) => {
        const { fixes } = await fixesAt(
            `${before}$slider('level', 0.5, 0, |1)${after}`,
        );
        expect(await apply(unwrapFix(fixes)!)).toBe(`${before}0.5${after}`);
    });

    test('swaps plainly, leaving any .range call as written', async () => {
        const { fixes } = await fixesAt(
            `out: $sine($slider('f', 2, 0, |5).range(100, 200));`,
        );
        const { added, text } = await applyUnchecked(unwrapFix(fixes)!);
        expect(text).toBe(`out: $sine($c(2).range(100, 200));`);
        expect(added).toEqual([expect.stringContaining('arguments')]);
    });

    test('is not offered in a patch with its own $c', async () => {
        const text = `const $c = (x) => x;\nout: $sine($slider('f', 2, 0, |5));`;
        const { fixes } = await fixesAt(text);
        expect(unwrapFix(fixes)).toBe(undefined);
    });

    test('is not offered outside a slider', async () => {
        const { fixes } = await fixesAt(`out: $saw($btn('|x'));`);
        expect(unwrapFix(fixes)).toBe(undefined);
    });
});

describe('a button and a toggle', () => {
    test.each([
        [
            `out: $adsr($btn('g|ate'));`,
            'Replace $btn with $toggleBtn',
            `out: $adsr($toggleBtn('gate', false));`,
        ],
        [
            `out: $adsr($toggleBtn('gate', true)|);`,
            'Replace $toggleBtn with $btn',
            `out: $adsr($btn('gate'));`,
        ],
        [
            `const g = $cGroup('g');\nout: $adsr($|btn('gate', g));`,
            'Replace $btn with $toggleBtn',
            `const g = $cGroup('g');\nout: $adsr($toggleBtn('gate', false, g));`,
        ],
        [
            `const g = $cGroup('g');\nout: $adsr($toggleBtn('gate', fal|se, g));`,
            'Replace $toggleBtn with $btn',
            `const g = $cGroup('g');\nout: $adsr($btn('gate', g));`,
        ],
        [
            `declare const $btn: (name: string) => Signal;\nout: $adsr($btn('g|ate'));`,
            'Replace $btn with $toggleBtn',
            `declare const $btn: (name: string) => Signal;\nout: $adsr($toggleBtn('gate', false));`,
        ],
    ])('%s: %s', async (marked, title, expected) => {
        const { fixes } = await fixesAt(marked);
        expect(await apply(titled(fixes, title))).toBe(expected);
    });

    test.each([
        `out: $adsr($btn(|));`,
        `out: $adsr($toggleBtn('gate', on|));`,
        `out: $adsr($btn(...args|));`,
        `out: $adsr(($btn)('gate'|));`,
        `out: $adsr($btn?.('gate'|));`,
        `const $toggleBtn = (x: string) => 1;\nout: $adsr($btn('gate'|));`,
    ])('stays as it is: %s', async (marked) => {
        const { fixes } = await fixesAt(marked);
        expect(fixes.filter(({ kind }) => kind === 'swap')).toEqual([]);
    });
});
