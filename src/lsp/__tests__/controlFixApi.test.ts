import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { docHints } from '../controlFixes/docHints';
import {
    addFix,
    addTitles,
    apply,
    fixesAt,
    wrapFix,
} from './controlFixHarness';
import { getRealDeclarations } from './lspTestHarness';
import { client, startClient } from './sharedClient';

startClient();

describe('API methods and functions', () => {
    test('a track() option wraps with the output level range', async () => {
        const { fixes } = await fixesAt(`$sine('c4').track({ gain: 2|.5 })`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$sine('c4').track({ gain: $slider('gain', 2.5, 0, 5) })`,
        );
    });

    test('track() adds its options as a new object argument', async () => {
        const { fixes } = await fixesAt(`$sine('c4').track(|)`);
        expect(addTitles(fixes)).toEqual([
            `Add slider for 'gain'`,
            `Add slider for 'pan'`,
            `Add slider for 'spread'`,
        ]);
        expect(await apply(addFix(fixes, 'pan'))).toBe(
            `$sine('c4').track({ pan: $slider('pan', 0, -5, 5) })`,
        );
    });

    test('a global function param wraps', async () => {
        const { fixes } = await fixesAt(`$setMainGain(2.|5)`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$setMainGain($slider('gain', 2.5, 0, 5))`,
        );
    });

    test('the main opacity of the video has its documented range', async () => {
        const { fixes } = await fixesAt(`$v.setMainOpacity(0.|5)`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$v.setMainOpacity($slider('opacity', 0.5, 0, 1))`,
        );
    });

    test('the number of a picture takes no control', async () => {
        const { fixes } = await fixesAt(`$v.src(1|)`);
        expect(fixes).toEqual([]);
    });

    test('.super takes the same controls as $super', async () => {
        const { fixes } = await fixesAt('$`c3 e3`.super((f) => $saw(f)|)');
        expect(await apply(addFix(fixes, 'detune'))).toBe(
            "$`c3 e3`.super((f) => $saw(f), { detune: $slider('detune', 0.18, 0, 12) })",
        );
        expect(await apply(addFix(fixes, 'width'))).toBe(
            "$`c3 e3`.super((f) => $saw(f), { width: $slider('width', 5, 0, 5) })",
        );
    });

    test("$super's options take the controls of the modules they feed", async () => {
        const voice = `(f) => $saw(f)`;
        const { fixes } = await fixesAt(`$super('c3', ${voice}|)`);
        expect(await apply(addFix(fixes, 'detune'))).toBe(
            `$super('c3', (f) => $saw(f), { detune: $slider('detune', 0.18, 0, 12) })`,
        );
        expect(await apply(addFix(fixes, 'width'))).toBe(
            `$super('c3', (f) => $saw(f), { width: $slider('width', 5, 0, 5) })`,
        );
        const opts = await fixesAt(`$super('c3', ${voice}, { unison: 7| })`);
        const out = await apply(addFix(opts.fixes, 'detune'));
        expect(out).toContain(`unison: 7`);
        expect(out).toContain(`detune: $slider('detune', 0.18, 0, 12)`);
    });

    test('a doc-stated range sets the slider range', async () => {
        const { fixes } = await fixesAt(`$phase.bend(1.|5)`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$phase.bend($slider('amount', 1.5, -5, 5))`,
        );
    });

    test('doc-stated defaults seed added option controls', async () => {
        const { fixes } = await fixesAt(`$c('a3').erratic(1|)`);
        expect(await apply(addFix(fixes, 'speed'))).toBe(
            `$c('a3').erratic(1, { speed: $slider('speed', 2, 0, 5) })`,
        );
        expect(await apply(addFix(fixes, 'bias'))).toBe(
            `$c('a3').erratic(1, { bias: $slider('bias', 0, -5, 5) })`,
        );
    });

    test('a param with no stated default is wrapped but never added', async () => {
        const { fixes } = await fixesAt(`$sine('c4').range(0|, 5)`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$sine('c4').range($slider('outMin', 0, 0, 5), 5)`,
        );
        expect(addTitles(fixes)).toEqual([]);
    });

    test.each([
        [`$sine('c4').pipeMix((s) => s`, `, $slider('mix', 2.5, 0, 5)`],
        [`$v.osc(4).pipeMix((s) => s`, `, $slider('mix', 0.5, 0, 1)`],
        [`$sine('c4').lpf('c5').wet(`, `$slider('mix', 2.5, 0, 5)`],
        [`$v.ramp().osc(4).wet(`, `$slider('mix', 0.5, 0, 1)`],
    ])('an unset crossfade is added half way: %s)', async (call, mix) => {
        const { fixes } = await fixesAt(`${call}|)`);
        expect((await apply(addFix(fixes, 'mix'))).replace(/\n */g, '')).toBe(
            `${call}${mix})`,
        );
    });

    test('rest arguments wrap', async () => {
        const { fixes } = await fixesAt(`$sine($c(1|, 2))`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$sine($c($slider('args', 1, 0, 5), 2))`,
        );
    });

    test('non-signal params and control calls offer nothing', async () => {
        expect((await fixesAt(`$sine('c4').setLanes(2|)`)).fixes).toEqual([]);
        expect((await fixesAt(`$setTempo(120|)`)).fixes).toEqual([]);
        const { fixes } = await fixesAt(`$slider('x', 1|, 0, 5)`);
        expect(fixes.map((f) => f.kind)).toEqual(['unwrap']);
    });

    test('an unknown option object blocks option adds', async () => {
        const { fixes } = await fixesAt(`$sine('c4').track(opts|)`);
        expect(addTitles(fixes)).toEqual([]);
    });
});

describe('video', () => {
    test('video functions and chains resolve', async () => {
        const direct = await fixesAt(`back: $v.osc(4|, $v.time)`);
        expect(await apply(wrapFix(direct.fixes))).toBe(
            `back: $v.osc($slider('freq', 4, 0, 5), $v.time)`,
        );
        const chain = await fixesAt(`$v.time.osc(0.|1)`);
        expect(await apply(wrapFix(chain.fixes))).toBe(
            `$v.time.osc($slider('freq', 0.1, 0, 5))`,
        );
        const mix = await fixesAt(`$v.ramp().osc(4).wet(1|)`);
        expect(await apply(wrapFix(mix.fixes))).toBe(
            `$v.ramp()\n  .osc(4)\n  .wet($slider('mix', 1, 0, 1))`,
        );
    });

    test('a video config takes member defaults from `@param config.*`', async () => {
        const { fixes } = await fixesAt(
            `back: $v.ramp('angular', { rotate: 0.125, | })`,
        );
        expect(addTitles(fixes)).toEqual([
            `Add slider for 'zoom'`,
            `Add slider for 'shiftX'`,
            `Add slider for 'shiftY'`,
        ]);
        expect(await apply(addFix(fixes, 'zoom'))).toBe(
            `back: $v.ramp('angular', { rotate: 0.125, zoom: $slider('zoom', 1, 0, 5) })`,
        );
        const wrap = await fixesAt(
            `back: $v.ramp('angular', { rotate: 0.1|25 })`,
        );
        expect(await apply(wrapFix(wrap.fixes))).toBe(
            `back: $v.ramp('angular', { rotate: $slider('rotate', 0.125, 0, 5) })`,
        );
    });

    test('a video config is created when the call has none', async () => {
        const { fixes } = await fixesAt(`back: $v.ramp('radial'|)`);
        expect(await apply(addFix(fixes, 'zoom'))).toBe(
            `back: $v.ramp('radial', { zoom: $slider('zoom', 1, 0, 5) })`,
        );
    });

    test('chains and methods take the defaults of the function they forward to', async () => {
        const { fixes } = await fixesAt(`$v.time.warp({ zoom: 2, | })`);
        expect(await apply(addFix(fixes, 'rotate'))).toBe(
            `$v.time.warp({ zoom: 2, rotate: $slider('rotate', 0, 0, 5) })`,
        );
        const osc = await fixesAt(`$v.time.osc(0.1, 0|)`);
        expect(addTitles(osc.fixes)).toEqual([`Add slider for 'offset'`]);
        const fold = await fixesAt(`$v.time.fold(|)`);
        expect(await apply(addFix(fold.fixes, 'gain'))).toBe(
            `$v.time.fold($slider('gain', 1, 0, 5))`,
        );
        const range = await fixesAt(`$v.time.range(0|)`);
        expect(await apply(addFix(range.fixes, 'max'))).toBe(
            `$v.time.range(0, $slider('max', 1, 0, 5))`,
        );
    });

    test('chain-only functions document their own defaults', async () => {
        const scroll = await fixesAt(`$v.time.scroll(0.1|)`);
        expect(await apply(addFix(scroll.fixes, 'y'))).toBe(
            `$v.time.scroll(0.1, $slider('y', 0, 0, 5))`,
        );
        const tint = await fixesAt(`$v.time.tint(0.3|)`);
        expect(await apply(addFix(tint.fixes, 'saturation'))).toBe(
            `$v.time.tint(0.3, $slider('saturation', 1, 0, 5))`,
        );
    });

    test('a video input without a numeric default is wrapped, never added', async () => {
        const { fixes } = await fixesAt(`back: $v.noise(4, 0, { | })`);
        expect(addTitles(fixes)).toEqual([]);
    });

    test('a video input written as a number wraps', async () => {
        const { fixes } = await fixesAt(`back: $v.noise(4, 0, { mapX: 2| })`);
        expect(await apply(wrapFix(fixes))).toBe(
            `back: $v.noise(4, 0, { mapX: $slider('mapX', 2, 0, 5) })`,
        );
    });

    test('a video receiver takes the video member of a shared name', async () => {
        const range = await fixesAt(`back: $v.osc(4).range(0.|2, 1)`);
        expect(await apply(wrapFix(range.fixes))).toBe(
            `back: $v.osc(4).range($slider('min', 0.2, 0, 5), 1)`,
        );
        const fold = await fixesAt(`back: $v.osc(4).fold(2|)`);
        expect(wrapFix(fold.fixes).title).toBe(`Wrap 'gain' in $slider`);
        expect(addTitles(fold.fixes)).toEqual([]);
        const mult = await fixesAt(`back: $v.osc(4).mult(2|)`);
        expect(wrapFix(mult.fixes).title).toBe(`Wrap 'b' in $slider`);
    });

    test('the family follows consts, channels, and video values', async () => {
        const bound = await fixesAt(`const o = $v.osc(4)\nback: o.fold(2|)`);
        expect(wrapFix(bound.fixes).title).toBe(`Wrap 'gain' in $slider`);
        const channel = await fixesAt(`back: $v.time.osc(0.1).r.range(0|, 1)`);
        expect(wrapFix(channel.fixes).title).toBe(`Wrap 'min' in $slider`);
        const track = await fixesAt(`glow: back.range(0|, 1)\nback: $v.osc(4)`);
        expect(wrapFix(track.fixes).title).toBe(`Wrap 'min' in $slider`);
        const value = await fixesAt(`back: $v.time.range(0|, 1)`);
        expect(wrapFix(value.fixes).title).toBe(`Wrap 'min' in $slider`);
    });

    test("a picture's track options have their documented ranges", async () => {
        const added: Record<string, string | undefined> = {};
        for (const name of ['opacity', 'x', 'y', 'hue', 'saturation']) {
            const { fixes } = await fixesAt(
                `pic: $v.osc(4).track({ zoom: 0.5, | })`,
            );
            const text = await apply(addFix(fixes, name));
            added[name] = /\$slider\([^)]*\)/.exec(text)?.[0];
        }
        expect(added).toEqual({
            hue: `$slider('hue', 0, -0.5, 0.5)`,
            opacity: `$slider('opacity', 1, 0, 1)`,
            saturation: `$slider('saturation', 1, 0, 2)`,
            x: `$slider('x', 0, -1, 1)`,
            y: `$slider('y', 0, -1, 1)`,
        });
        const zoom = await fixesAt(`pic: $v.osc(4).track({ zoom: 0.|5 })`);
        expect(await apply(wrapFix(zoom.fixes))).toBe(
            `pic: $v.osc(4).track({ zoom: $slider('zoom', 0.5, 0, 4) })`,
        );
    });

    test('a video call returning audio leaves the video family', async () => {
        const { fixes } = await fixesAt(
            `$sine($v.osc(4).toCV().range(0|, 5)).track()`,
        );
        expect(wrapFix(fixes).title).toBe(`Wrap 'outMin' in $slider`);
        const fn = await fixesAt(
            `$sine($v.toCV($v.osc(4)).range(0|, 5)).track()`,
        );
        expect(wrapFix(fn.fixes).title).toBe(`Wrap 'outMin' in $slider`);
    });

    test('an audio chain resolves to its module', async () => {
        const { fixes } = await fixesAt(`$sine('c4').fold(2|).track()`);
        expect(wrapFix(fixes).title).toBe(`Wrap 'amount' in $slider`);
    });
});

/** Declarations that state what the DSL's own do not. */
const DECLARATIONS = `
export {};
declare global {
  interface Collection { amp(factor: Poly<Signal>): Collection; }
  type Signal = number | string | Collection;
  type Poly<T> = T | T[];
  /** Shapes \`x\`, 0 to 5, default 2. */
  function $shaped(x?: Poly<Signal>): Collection;
  /** Mixes by \`amount\`, 0 to 5, default 2. */
  function $mixed(x?: Poly<Signal>, amount?: Poly<Signal>): Collection;
  /** @param ratio 1–5 */
  function $above(ratio: Poly<Signal>): Collection;
  /** @param ratio -5..-2 */
  function $below(ratio: Poly<Signal>): Collection;
  function $pair(pair: [number, Signal?], amount?: Signal): Collection;
  function $slider(label: string, value: number, min: number, max: number): Collection;
}
`;

describe('what declarations state', () => {
    beforeAll(() => {
        client.server.updateDeclarations(
            DECLARATIONS,
            getRealDeclarations().docsIndex,
            [],
        );
    });

    afterAll(() => {
        const { docsIndex, libSource, schemas } = getRealDeclarations();
        client.server.updateDeclarations(libSource, docsIndex, schemas);
    });

    test('a summary naming a param documents it', async () => {
        const { fixes } = await fixesAt('$shaped(|)');
        expect(await apply(addFix(fixes, 'x'))).toBe(
            `$shaped($slider('x', 2, 0, 5))`,
        );
    });

    test('a summary naming another param documents none of the first', async () => {
        const { fixes } = await fixesAt('$mixed(|)');
        expect(addTitles(fixes)).toEqual([]);
    });

    test.each([
        ['$above(|)', "$above($slider('ratio', 1, 1, 5))"],
        ['$below(|)', "$below($slider('ratio', -2, -5, -2))"],
    ])(
        'a range without 0 starts at its end nearest 0: %s',
        async (marked, expected) => {
            const { fixes } = await fixesAt(marked);
            expect(await apply(addFix(fixes, 'ratio'))).toBe(expected);
        },
    );

    test('an optional part of a tuple takes a control', async () => {
        const { fixes } = await fixesAt('$pair([1, |2])');
        expect(await apply(wrapFix(fixes))).toBe(
            "$pair([1, $slider('pair', 2, 0, 5)])",
        );
    });

    test('placeholder shoreline.d.ts during startup does not poison LibIndex cache', async () => {
        const { docsIndex, libSource, schemas } = getRealDeclarations();
        // Use a fresh schemas reference so this test owns its LibCache entry.
        const freshSchemas = [...schemas];
        // Simulate tsc still holding the initial placeholder `export {};\n`
        // while `this.schemas` is already populated, and a method call on an
        // unresolved `$` expression triggers `indexOf` before declarations reload.
        client.server.updateDeclarations(
            'export {};\n',
            docsIndex,
            freshSchemas,
        );
        await fixesAt('lead: $saw($`c a g e`.trans(`-24`|), {})');

        // Now declarations finish loading under the same `schemas` reference.
        client.server.updateDeclarations(libSource, docsIndex, freshSchemas);

        const sawUntitled = await fixesAt("$s|aw('c4')");
        expect(addTitles(sawUntitled.fixes)).toContain(
            "Add slider for 'shape'",
        );
        const sawLead = await fixesAt(
            'lead: $saw($`c a g e`.trans(`-24`), {|})',
        );
        expect(addTitles(sawLead.fixes)).toContain("Add slider for 'shape'");
    });
});

describe('docHints', () => {
    test('reads ranges and defaults', async () => {
        expect(docHints('wet/dry blend, 0–5 (default 5 = fully wet)')).toEqual({
            defaultValue: 5,
            range: { max: 5, min: 0 },
        });
        expect(docHints('Bend by `amount` (-5..5; 0 is linear)')).toEqual({
            range: { max: 5, min: -5 },
        });
        expect(docHints('±5 makes it one-sided (default 0)')).toEqual({
            defaultValue: 0,
            range: { max: 5, min: -5 },
        });
    });

    test('ignores values with units and hyphenated counts', async () => {
        expect(docHints('crossover (V/Oct, default ~120 Hz)')).toEqual({});
        expect(docHints('makeup (default 1V ≈ +4.8dB)')).toEqual({});
        expect(docHints('channel (0-63)')).toEqual({});
    });
});
