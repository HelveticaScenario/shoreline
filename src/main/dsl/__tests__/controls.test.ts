/** Sliders and buttons build their signals and the controls the panel shows. */

import { describe, expect, test } from 'vitest';
import type { PatchGraph } from '@modular/core';
import { runPatch } from './runPatch';
import { execPatch, findModules } from './patchQueries';

describe('sliders', () => {
    test('$slider creates a signal module and returns slider def', () => {
        const result = runPatch(
            'const vol = $slider("Volume", 0.5, 0, 1)\nout: $sine("C4").amp(vol)',
        );
        expect(result.sliders.length).toBe(1);
        expect(result.sliders[0].label).toBe('Volume');
        expect(result.sliders[0].value).toBe(0.5);
        expect(result.sliders[0].min).toBe(0);
        expect(result.sliders[0].max).toBe(1);
    });

    test('$slider duplicate label throws', () => {
        expect(() =>
            execPatch(`
                out: $c(
                    $slider("Freq", 440, 20, 20000),
                    $slider("Freq", 880, 20, 20000),
                )
            `),
        ).toThrow('unique');
    });

    test('$slider result is re-rangeable via 2-arg .range()', () => {
        // The slider's control declares [100, 8000], so the 2-arg .range()
        // leaves the input range to the engine, which maps from it.
        const result = runPatch(
            'out: $slider("Cutoff", 1000, 100, 8000).range(0, 5)',
        );
        expect(result.sliders.length).toBe(1);
        const [control] = findModules(result.patch, '_smoothControl');
        expect(control.params).toMatchObject({ max: 8000, min: 100 });
        const remaps = findModules(result.patch, '$remap');
        expect(remaps.length).toBe(1);
        expect(remaps[0].params).not.toHaveProperty('inMin');
        expect(remaps[0].params.outMin).toBe(0);
        expect(remaps[0].params.outMax).toBe(5);
    });

    test('$slider records its call site', () => {
        const result = runPatch('const a = 1\nout:\n  $slider("x", 1, 0, 2)');
        expect(result.sliders[0].sourceLocation).toMatchObject({
            column: 3,
            line: 3,
        });
    });

    test('$slider number values report the number unit', () => {
        const result = runPatch('out: $slider("Level", 2.5, 0, 5)');
        expect(result.sliders[0].unit).toBe('number');
        expect(result.sliders[0].value).toBe(2.5);
    });

    test('$slider hz strings convert to V/Oct volts', () => {
        const result = runPatch(
            'out: $sine($slider("Pitch", "440hz", "55hz", "1760hz"))',
        );
        const s = result.sliders[0];
        const C4_HZ = 261.6255653005986;
        expect(s.unit).toBe('hz');
        expect(s.value).toBeCloseTo(Math.log2(440 / C4_HZ), 10);
        expect(s.min).toBeCloseTo(Math.log2(55 / C4_HZ), 10);
        expect(s.max).toBeCloseTo(Math.log2(1760 / C4_HZ), 10);
    });

    test('$slider note strings convert to V/Oct volts', () => {
        const result = runPatch('out: $saw($slider("Root", "c4", "c2", "c6"))');
        const s = result.sliders[0];
        expect(s.unit).toBe('note');
        expect(s.value).toBe(0);
        expect(s.min).toBe(-2);
        expect(s.max).toBe(2);
    });

    test('$slider bare note letter defaults to octave 4', () => {
        const result = runPatch('out: $sine($slider("Root", "a", "c2", "c6"))');
        expect(result.sliders[0].value).toBeCloseTo(9 / 12, 10);
    });

    test('$slider mixed units throw', () => {
        expect(() => execPatch('$slider("x", "440hz", 0, 5)')).toThrow(
            'must all be numbers, all hz strings, or all note strings',
        );
        expect(() => execPatch('$slider("x", "c4", "20hz", "2000hz")')).toThrow(
            'must all be numbers, all hz strings, or all note strings',
        );
    });

    test('$slider invalid strings throw', () => {
        expect(() => execPatch('$slider("x", "0hz", "1hz", "2hz")')).toThrow(
            'positive',
        );
        expect(() => execPatch('$slider("x", "-5hz", "1hz", "2hz")')).toThrow(
            'positive',
        );
        expect(() => execPatch('$slider("x", "h4", "c2", "c6")')).toThrow(
            'invalid slider value',
        );
        expect(() =>
            execPatch('$slider("x", "440 hz", "55hz", "880hz")'),
        ).toThrow('invalid slider value');
    });

    test('$slider min >= max in volts throws for hz strings', () => {
        expect(() =>
            execPatch('$slider("x", "440hz", "880hz", "220hz")'),
        ).toThrow('less than max');
    });

    test('$slider value, min, and max must be literals', () => {
        expect(() => execPatch('const v = 1\n$slider("x", v, 0, 5)')).toThrow(
            'value (argument 2) must be a numeric or string literal',
        );
        expect(() => execPatch('const lo = 0\n$slider("x", 1, lo, 5)')).toThrow(
            'min (argument 3) must be a numeric or string literal',
        );
        expect(() => execPatch('$slider("x", 1, 0, 2 + 3)')).toThrow(
            'max (argument 4) must be a numeric or string literal',
        );
        expect(() =>
            execPatch('out: $slider("x", -1, -2, -0.5)'),
        ).not.toThrow();
    });

    test('$slider errors name the slider and the offending argument', () => {
        expect(() => execPatch('$slider("cutoff", 500, "h4", 1000)')).toThrow(
            '$slider("cutoff") min:',
        );
        expect(() => execPatch('$slider("lfo", "0hz", "1hz", "2hz")')).toThrow(
            '$slider("lfo") value:',
        );
    });

    test('control literals may be backtick strings without interpolation', () => {
        const result = runPatch(`
            const g = $cGroup(\`Synth\`)
            out: $saw($slider(\`Root\`, \`c3\`, \`c2\`, \`c5\`, g))
            out2: $btn(\`Kick\`)
        `);
        expect(result.sliders.map((s) => [s.group, s.label])).toEqual([
            [['Synth'], 'Root'],
        ]);
        expect(() => execPatch('const n = 1\nout: $btn(`Kick ${n}`)')).toThrow(
            'label (argument 1) must be a string literal',
        );
    });

    test('$slider labels differing only in punctuation get distinct modules', () => {
        const result = runPatch(`
            out: $slider("run fast", 0, -1, 1)
            out2: $slider("run.fast", 0, -1, 1)
        `);
        const ids = result.sliders.map((s) => s.moduleId);
        expect(new Set(ids).size).toBe(2);
    });
});

describe('buttons', () => {
    /** Read the constant volts off a $signal module's params. */
    function signalSource(patch: PatchGraph, id: string): unknown {
        const m = patch.modules.find((mod) => mod.id === id);
        expect(m).toBeDefined();
        const source = (m as { params: { value: unknown } }).params.value;
        return Array.isArray(source) ? source[0] : source;
    }

    test('$btn creates a gate button backed by a low signal', () => {
        const source = 'out: $sine("c4").amp($adsr($btn("play")))';
        const result = runPatch(source);
        expect(result.buttons.length).toBe(1);
        expect(result.buttons[0]).toEqual({
            group: ['out'],
            label: 'play',
            mode: 'gate',
            moduleId: '__button_out/play',
            sourceLocation: {
                column: source.indexOf('$btn') + 1,
                line: 1,
                offset: source.indexOf('$btn'),
            },
            value: false,
        });
        expect(signalSource(result.patch, '__button_out/play')).toBe(0);
    });

    test('$btn with extra arguments throws', () => {
        expect(() =>
            execPatch('const g = $cGroup("G")\n$btn("x", g, 0.1)'),
        ).toThrow('takes a label and an optional group');
    });

    test('$toggleBtn requires a boolean initial state', () => {
        expect(() => execPatch('$toggleBtn("t")')).toThrow('true or false');
        expect(() => execPatch('$toggleBtn("t", 1)')).toThrow('true or false');
    });

    test('$toggleBtn with extra arguments throws', () => {
        expect(() =>
            execPatch('const g = $cGroup("G")\n$toggleBtn("t", false, g, 0.2)'),
        ).toThrow('takes label, initial state, and an optional group');
    });

    test('button labels differing only in punctuation get distinct modules', () => {
        const result = runPatch(`
            out: $btn("run fast")
            out2: $toggleBtn("run.fast", false)
        `);
        const ids = result.buttons.map((b) => b.moduleId);
        expect(new Set(ids).size).toBe(2);
    });

    test('$toggleBtn initial true starts the signal high', () => {
        const result = runPatch(
            'out: $saw("c2").amp(\n    $toggleBtn("drone", true))',
        );
        expect(result.buttons[0]).toEqual({
            group: ['out'],
            label: 'drone',
            mode: 'toggle',
            moduleId: '__button_out/drone',
            sourceLocation: { column: 5, line: 2, offset: 25 },
            value: true,
        });
        expect(signalSource(result.patch, '__button_out/drone')).toBe(5);
    });

    test('duplicate labels throw across sliders and buttons', () => {
        expect(() =>
            execPatch('out: $c($slider("a", 0, -1, 1), $btn("a"))'),
        ).toThrow('already used by a $slider()');
        expect(() =>
            execPatch('out: $c($btn("a"), $toggleBtn("a", false))'),
        ).toThrow('unique');
        expect(() =>
            execPatch(
                'out: $c($toggleBtn("a", false), $slider("a", 0, -1, 1))',
            ),
        ).toThrow('already used by a button');
    });

    test('$btn chains through .hold for fixed-length triggers', () => {
        const result = runPatch(
            'out: $sine("c4").amp($adsr($btn("hit").hold(0.2)))',
        );
        const holds = findModules(result.patch, '$hold');
        expect(holds.length).toBe(1);
        expect(JSON.stringify(holds[0].params.input)).toContain(
            '__button_out/hit',
        );
        expect(holds[0].params.time).toBe(0.2);
    });

    test('$btn result is re-rangeable via 2-arg .range()', () => {
        const result = runPatch('out: $btn("mod").range(0, 1)');
        expect(result.buttons.length).toBe(1);
        const remaps = findModules(result.patch, '$remap');
        expect(remaps.length).toBe(1);
        expect(remaps[0].params).not.toHaveProperty('inMin');
        const signals = findModules(result.patch, '$signal');
        expect(signals.map((m) => m.params)).toContainEqual(
            expect.objectContaining({ max: 5, min: 0 }),
        );
    });
});
