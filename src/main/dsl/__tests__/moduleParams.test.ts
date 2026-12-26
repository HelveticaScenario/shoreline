/** Modules built by a patch carry the params the patch gives them. */

import { describe, expect, test } from 'vitest';
import type { ModuleSchema } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { cable, execPatch, findModules, params } from './patchQueries';
import { enoscScalePresets } from '../../../shared/dsl/enoscScales';

describe('pitch inputs', () => {
    test('note and Hz strings reach the module as written, in either case', () => {
        for (const pitch of ['C4', '440hz', '440Hz', '261.63hz']) {
            expect(
                params(execPatch(`out: $sine("${pitch}")`), '$sine'),
            ).toEqual({ freq: pitch });
        }
    });

    test('$hzToV, $note and a bare number give V/Oct volts', () => {
        const freq = (source: string) =>
            params(execPatch(source), '$sine').freq as number;
        // A4 (440 Hz) is three quarters of an octave above C4.
        expect(freq('out: $sine($hzToV(440))')).toBeCloseTo(0.75);
        expect(freq('out: $sine($note("A4"))')).toBeCloseTo(0.75);
        expect(freq('out: $sine(0.25)')).toBe(0.25);
    });

    test('$hzToV() of a signal converts through _hz wired to that signal', () => {
        const patch = execPatch(
            "const f = $slider('pitch', 220, 100, 500); out: $sine($hzToV(f))",
        );
        const [conversion] = findModules(patch, '_hz');
        expect(conversion.params.input).toEqual([
            expect.objectContaining({
                type: 'cable',
                module: '__slider_f/pitch',
            }),
        ]);
        const [sine] = findModules(patch, '$sine');
        expect(sine.params.freq).toEqual([
            expect.objectContaining({ type: 'cable', module: conversion.id }),
        ]);
    });

    test('$hzToV() of a number array converts each number at script time', () => {
        const patch = execPatch('out: $saw($hzToV([220, 440]))');
        expect(findModules(patch, '_hz')).toHaveLength(0);
        const [saw] = findModules(patch, '$saw');
        const freq = saw.params.freq as number[];
        expect(freq[0]).toBeCloseTo(Math.log2(220 / 261.6255653005986));
        expect(freq[1]).toBeCloseTo(freq[0] + 1);
    });

    test('$hzToV() mixing numbers and signals converts on the audio thread', () => {
        const patch = execPatch(
            "out: $saw($hzToV([220, $slider('pitch', 330, 100, 500)]))",
        );
        const [conversion] = findModules(patch, '_hz');
        expect((conversion.params.input as unknown[])[0]).toBe(220);
    });

    test.each(['"440hz"', '"C4"', '[220, "440hz"]'])(
        '$hzToV(%s) rejects note and Hz strings',
        (arg) => {
            expect(() => execPatch(`out: $sine($hzToV(${arg}))`)).toThrow(
                /already pitches/,
            );
        },
    );

    test.each(['0', '-5', '[220, 0]'])(
        '$hzToV(%s) rejects frequencies at or below 0 Hz',
        (arg) => {
            expect(() => execPatch(`out: $sine($hzToV(${arg}))`)).toThrow(
                /Frequency must be positive/,
            );
        },
    );
});

describe('module params', () => {
    test('$saw takes its shape from the config', () => {
        expect(
            params(execPatch('out: $saw("A3", { shape: 2.5 })'), '$saw'),
        ).toEqual({ freq: 'A3', shape: 2.5 });
    });

    test('$pulse takes its width from the config', () => {
        expect(
            params(execPatch('out: $pulse("C4", { width: 1.0 })'), '$pulse'),
        ).toEqual({ freq: 'C4', width: 1 });
    });

    test('$noise takes its color', () => {
        expect(params(execPatch('out: $noise("pink")'), '$noise')).toEqual({
            color: 'pink',
        });
    });

    test('$lpf filters its input at the cutoff', () => {
        expect(
            params(execPatch('out: $lpf($saw("C3"), "C5")'), '$lpf'),
        ).toEqual({ input: [cable('out/$saw-1')], cutoff: 'C5' });
    });

    test('$bpf takes its center and resonance in order', () => {
        expect(
            params(execPatch('out: $bpf($saw("C3"), "C5", 4)'), '$bpf'),
        ).toEqual({
            input: [cable('out/$saw-1')],
            center: 'C5',
            resonance: 4,
        });
    });

    test('$adsr reads its gate and stage times', () => {
        const patch = execPatch(
            'out: $adsr($clock._beatTrigger, { attack: 0.1, decay: 0.2, sustain: 3, release: 0.5 })',
        );
        expect(params(patch, '$adsr')).toEqual({
            gate: [cable('ROOT_CLOCK', 'beatTrigger')],
            attack: 0.1,
            decay: 0.2,
            sustain: 3,
            release: 0.5,
        });
    });

    test('$perc reads its trigger and decay', () => {
        const patch = execPatch(
            'out: $perc($clock._beatTrigger, { decay: 0.3 })',
        );
        expect(params(patch, '$perc')).toEqual({
            trigger: [cable('ROOT_CLOCK', 'beatTrigger')],
            decay: 0.3,
        });
    });

    test('an array of notes is one lane per note', () => {
        expect(
            params(execPatch('out: $sine(["C3", "E3", "G3"])'), '$sine'),
        ).toEqual({ freq: ['C3', 'E3', 'G3'] });
    });

    test('a module on a polyphonic signal reads every lane', () => {
        expect(
            params(execPatch('out: $lpf($saw(["C3", "E3"]), "C5")'), '$lpf'),
        ).toEqual({
            input: [cable('out/$saw-1'), cable('out/$saw-1', 'output', 1)],
            cutoff: 'C5',
        });
    });
});

describe('mixing', () => {
    test('$mix mixes the signals it is given, in the mode asked', () => {
        const patch = execPatch(
            'out: $mix([$sine("C4"), $saw("E4")], { mode: "average" })',
        );
        expect(params(patch, '$mix')).toEqual({
            inputs: [cable('out/$sine-1', 'sin'), cable('out/$saw-1')],
            mode: 'average',
        });
    });

    test('$pan takes its position and spread', () => {
        const patch = execPatch(
            'out: $pan($sine(["C3", "E3", "G3"]), 0, { spread: 5 })',
        );
        expect(params(patch, '$pan')).toEqual({
            input: [0, 1, 2].map((lane) => cable('out/$sine-1', 'sin', lane)),
            pan: 0,
            spread: 5,
        });
    });
});

describe('modulation routing', () => {
    test("an LFO's output drives another oscillator's pitch", () => {
        const patch = execPatch(`
            const lfo = $sine($hzToV(2))
            out: $sine(lfo.amp(1).add(0))
        `);
        const [lfo, carrier] = findModules(patch, '$sine');
        expect(params(patch, '$amp').input).toEqual([cable(lfo.id, 'sin')]);
        expect(params(patch, '$add').input).toEqual([cable('out/$amp-1')]);
        expect(carrier.params.freq).toEqual([cable('out/$add-1')]);
    });

    test('an envelope ranged into pitch drives a filter cutoff', () => {
        const patch = execPatch(`
            const osc = $saw("C3")
            const env = $adsr($clock._beatTrigger, { attack: 0.01, decay: 0.3, sustain: 2, release: 0.5 })
            out: $lpf(osc, env.range("C3", "C6"))
        `);
        expect(params(patch, '$remap')).toEqual({
            input: [cable('env/$adsr-1')],
            outMin: 'C3',
            outMax: 'C6',
        });
        expect(params(patch, '$lpf')).toEqual({
            input: [cable('osc/$saw-1')],
            cutoff: [cable('out/$remap-1')],
        });
    });
});

describe('fx modules', () => {
    test('$pWarp', () => {
        const patch = execPatch(
            'out: $pSine($pWarp($ramp("C4"), $phase.crush(3, $phase.feedback(1))))',
        );
        const [warp] = findModules(patch, '$pWarp');
        expect(warp.params.phase).toEqual({
            type: 'pipe',
            first: { type: 'crush', amount: 3 },
            second: { type: 'feedback', amount: 1 },
        });
    });

    test('$enosc', () => {
        const patch = execPatch(
            'out: $enosc("c3", $enosc.scale.minor, { spread: 2, phase: $phase.pulsar(2), cheby: 1, effectOrder: "scf" })._low',
        );
        const [enosc] = findModules(patch, '$enosc');
        expect(enosc.params.scale).toEqual({ type: 'minor' });
        expect(enosc.params.phase).toEqual({ type: 'pulsar', amount: 2 });
        expect(enosc.params.effectOrder).toBe('scf');
    });

    test('$enosc.scale.custom parses its notes', () => {
        const patch = execPatch(
            'out: $enosc("c2", $enosc.scale.custom(" 0 3.5  7 ", false))',
        );
        const [enosc] = findModules(patch, '$enosc');
        expect(enosc.params.scale).toEqual({
            type: 'custom',
            notes: [0, 3.5, 7],
            repeatsOctave: false,
        });
    });

    test('$enosc.scale offers every preset the engine accepts', () => {
        const presets = enoscScalePresets(schemas as ModuleSchema[]);
        expect(presets.length).toBe(20);
        const source = presets
            .map(({ name }) => `${name}: $enosc("c2", $enosc.scale.${name})`)
            .join('\n');
        const scales = findModules(execPatch(source), '$enosc').map(
            (m) => m.params.scale,
        );
        expect(scales).toEqual(presets.map(({ name }) => ({ type: name })));
    });

    test('$enosc.scale.custom rejects a missing repeatsOctave', () => {
        expect(() =>
            execPatch('out: $enosc("c2", $enosc.scale.custom("0 3 7"))'),
        ).toThrow(/repeatsOctave must be true or false/);
    });

    test('$enosc.scale.custom rejects non-numeric notes', () => {
        expect(() =>
            execPatch('out: $enosc("c2", $enosc.scale.custom("0 b3 7", true))'),
        ).toThrow(/not a space-separated list of numbers/);
    });

    test('$fold and $cheby take their amount', () => {
        expect(
            params(execPatch('out: $fold($sine("C4"), 3)'), '$fold'),
        ).toEqual({ input: [cable('out/$sine-1', 'sin')], amount: 3 });
        expect(
            params(execPatch('out: $cheby($sine("C4"), 2)'), '$cheby'),
        ).toEqual({ input: [cable('out/$sine-1', 'sin')], amount: 2 });
    });

    test('$filterDC filters its input', () => {
        expect(
            params(execPatch('out: $filterDC($sine("C4"))'), '$filterDC'),
        ).toEqual({ input: [cable('out/$sine-1', 'sin')] });
    });

    test('$comp accepts ratio < 1 for expansion', () => {
        const source = `
            // ratio 0.5 = upward expansion above threshold (boost loud)
            // upwardRatio 0.5 = downward expansion below threshold (gate)
            out: $comp($saw("C3"), {
                threshold: 1.0, ratio: 0.5,
                upwardThreshold: 0.3, upwardRatio: 0.5,
            })
        `;
        expect(params(execPatch(source), '$comp')).toEqual({
            input: [cable('out/$saw-1')],
            threshold: 1,
            ratio: 0.5,
            upwardThreshold: 0.3,
            upwardRatio: 0.5,
        });
    });

    test('$comp accepts sidechain + upward params', () => {
        const source = `
            const kick = $sine("C2")
            const pad = $saw("A3")
            out: $comp(pad, {
                sidechain: kick,
                threshold: 1.0, ratio: 8,
                upwardThreshold: 0.5, upwardRatio: 4,
                attack: 0.005, release: 0.2,
            })
        `;
        expect(params(execPatch(source), '$comp')).toEqual({
            input: [cable('pad/$saw-1')],
            sidechain: [cable('kick/$sine-1', 'sin')],
            threshold: 1,
            ratio: 8,
            upwardThreshold: 0.5,
            upwardRatio: 4,
            attack: 0.005,
            release: 0.2,
        });
    });
});

describe('$cross', () => {
    test('default weight range is [0, 5] (5 = unity), as the generated docs state', () => {
        const patch = execPatch(
            "out: $sine(['c', 'e']).amp($cross(2, $sine('0.25hz').range(0, 1)))",
        );
        const track = findModules(patch, '$keyframes')[0];
        expect(track.params.keyframes).toEqual([
            [[5, 0], 0],
            [[0, 5], 1],
        ]);
    });
});
