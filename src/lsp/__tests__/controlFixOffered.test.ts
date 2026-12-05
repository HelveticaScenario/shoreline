import { describe, expect, test } from 'vitest';
import { addTitles, fixesAt, wrapFix, wrapped } from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('only the value of a signal param', () => {
    test.each([
        `$setTempo(12|0)`,
        `$sine(100 + |2)`,
        `const x = [1, 2]\n$sine(x[|0])`,
        `$sine(Math.max(1, |2))`,
        `Array.from({ length: |4 }, () => 1)`,
        `console.log(tr|ue)`,
        `$sine('c4').lpf(100).wet(1 > |2 ? 1 : 2)`,
        `$lpf(|1, '1000hz')`,
        `$pulse('a3', { id: 'o|sc' })`,
        `const o = { width: |1 }`,
        `$sine((() => |1)())`,
        '$sine(`${|1}`)',
        `$sine(x := |1)`,
    ])('%s', async (marked) => {
        const { fixes } = await fixesAt(marked);
        expect(fixes.filter(({ kind }) => kind === 'wrap')).toEqual([]);
    });

    test('a value inside the arguments of a chained call', async () => {
        expect(await wrapped(`$sine('c4').range(|0, 5)`)).toBe(
            `$sine('c4').range($slider('outMin', 0, 0, 5), 5)`,
        );
    });

    test('a value of a type a patch gives as any is named by its method', async () => {
        expect(await wrapped(`const s: any = $saw('c2')\ns.amp(0.|3)`)).toBe(
            `const s: any = $saw('c2')\ns.amp($slider('factor', 0.3, 0, 10))`,
        );
        expect(
            await wrapped(
                `const s: any = $saw('c2')\ns.mi.chorus({ amount: 2|.5 })`,
            ),
        ).toBe(
            `const s: any = $saw('c2')\ns.mi.chorus({ amount: $slider('amount', 2.5, 0, 5) })`,
        );
    });

    test.each([
        [
            `$saw('c2').lpff(200).hpf('c3', |2)`,
            `$saw('c2')\n  .lpff(200)\n  .hpf('c3', $slider('resonance', 2, 0, 5))`,
        ],
        [
            `$saww('c2').lpf('c3', |2)`,
            `$saww('c2').lpf('c3', $slider('resonance', 2, 0, 5))`,
        ],
        [
            `const s = $saww('c2')\ns.lpf('c3', |2)`,
            `const s = $saww('c2')\ns.lpf('c3', $slider('resonance', 2, 0, 5))`,
        ],
        [
            `$lpf($saww('c2'), 'c3', |2)`,
            `$lpf($saww('c2'), 'c3', $slider('resonance', 2, 0, 5))`,
        ],
    ])('a misspelt name leaves the rest: %s', async (marked, expected) => {
        expect(await wrapped(marked)).toBe(expected);
    });

    test.each([
        `Maht.exp(|1)`,
        `nothing.lpf('c3', |2)`,
        `$saw('c2').lpff('c3', |2)`,
        `$saww(|2)`,
    ])('a misspelt name says nothing: %s', async (marked) => {
        expect((await fixesAt(marked)).fixes).toEqual([]);
    });

    test("a method of the patch's own is not the module of its name", async () => {
        const { fixes } = await fixesAt(
            `const own = { lpf: (cutoff: number) => cutoff }\nown.lpf(|1)`,
        );
        expect(fixes).toEqual([]);
    });

    test('a function of the patch takes the fixes of its call', async () => {
        expect(
            await wrapped(
                `const voice = (f: Signal) => $saw(f).lpf('1000hz', |1)\nkick: voice('c2')`,
            ),
        ).toBe(
            `const voice = (f: Signal) => $saw(f).lpf('1000hz', $slider('resonance', 1, 0, 5))\nkick: voice('c2')`,
        );
    });
});

describe('names of the patch', () => {
    test.each([
        `const $slider = (x: number) => x\n$pulse('a3', { width: |2 })`,
        `function $slider() {}\n$pulse('a3', { width: |2 })`,
        `const f = ($slider: number) => $pulse('a3', { width: |2 })`,
        `$sine($slider := 1)\n$pulse('a3', { width: |2 })`,
    ])('no fix calls it: %s', async (marked) => {
        const { fixes } = await fixesAt(marked);
        expect(fixes.map(({ title }) => title)).toEqual([
            `Add button for 'restart'`,
        ]);
    });

    test('another scope has it', async () => {
        const { fixes } = await fixesAt(
            `const f = ($slider: number) => $slider\n$pulse('a3', { width: |2 })`,
        );
        expect(wrapFix(fixes).title).toBe(`Wrap 'width' in $slider`);
    });
});

describe('the preferred fix', () => {
    test('one preferred fix, at the literal alone', async () => {
        const { fixes } = await fixesAt(`$adsr(|5)`);
        expect(
            fixes.filter(({ preferred }) => preferred).map((f) => f.title),
        ).toEqual([`Replace 'gate' with $toggleBtn`]);
        const onKey = await fixesAt(`$pulse('a3', { wi|dth: 2 })`);
        expect(onKey.fixes.some(({ preferred }) => preferred)).toBe(false);
    });
});

describe('places with no control to offer', () => {
    test('a value already wrapped in $slider offers no wrap', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { width: $slider('width', 2.|5, 0, 5) }).track();`,
        );
        expect(fixes.filter((f) => f.kind === 'wrap')).toHaveLength(0);
        expect(addTitles(fixes)).toContain(`Add slider for 'pwm'`);
    });

    test('an identifier value offers no wrap but adds remain', async () => {
        const { fixes } = await fixesAt(
            `const x = 1;\n$pulse('a3', { width: x| }).track();`,
        );
        expect(fixes.filter((f) => f.kind === 'wrap')).toHaveLength(0);
        expect(addTitles(fixes)).toContain(`Add slider for 'pwm'`);
    });

    test('unknown callees produce nothing', async () => {
        expect((await fixesAt(`foo(1.|5);`)).fixes).toEqual([]);
        expect((await fixesAt(`Math.max(1.|5);`)).fixes).toEqual([]);
    });

    test('sugar on a non-DSL root produces nothing', async () => {
        expect((await fixesAt(`'str'.amp(0.|3);`)).fixes).toEqual([]);
    });

    test('a non-signal config key offers no wrap', async () => {
        const { fixes } = await fixesAt(`$pulse('a3', { id: |3 }).track();`);
        expect(fixes.filter((f) => f.kind === 'wrap')).toHaveLength(0);
    });

    test('cursor outside any call produces nothing', async () => {
        expect(
            (await fixesAt(`const x = 1;|\n$pulse('a3').track();`)).fixes,
        ).toEqual([]);
    });

    test('a unary plus literal is not wrapped', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { width: +|3 }).track();`,
        );
        expect(fixes.filter((f) => f.kind === 'wrap')).toEqual([]);
    });

    test('a JS global method is not mistaken for a sugar method', async () => {
        expect((await fixesAt(`Math.exp(1|);`)).fixes).toEqual([]);
        expect((await fixesAt(`JSON.lpf('100hz', 2|);`)).fixes).toEqual([]);
    });

    test('a fix that uncovers another syntax error', async () => {
        const { fixes } = await fixesAt(`$pulse('a3', { width: 2 pwm: 1| }))`);
        expect(fixes.map(({ title }) => title)).toEqual([
            `Wrap 'pwm' in $slider`,
        ]);
    });
});
