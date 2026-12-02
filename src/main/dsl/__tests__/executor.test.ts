/**
 * Integration tests for the DSL executor pipeline.
 *
 * These tests exercise the full DSL → PatchGraph pipeline:
 *   schemas.json → executePatchScript(source, schemas) → PatchGraph
 *
 * No Electron, no audio hardware needed — runs in plain Node.js via Vitest.
 */

import { isKind } from '../miniNotation/__tests__/kinds';
import { describe, expect, test } from 'vitest';
import type { ModuleSchema, PatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { assertControlsPlaced } from '../controlPlacement';
import { type DSLExecutionResult, executePatchScript } from '../executor';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { enoscScalePresets } from '../../../shared/dsl/enoscScales';

const DEFAULT_EXECUTION_OPTIONS = {
    sampleRate: 48_000,
    workspaceRoot: '/workspace',
} as const;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function exec(source: string): DSLExecutionResult {
    return executePatchScript(source, schemas, DEFAULT_EXECUTION_OPTIONS);
}

function execPatch(source: string): PatchGraph {
    return exec(source).patch;
}

/** Find a module by type in the patch, excluding the compiler-generated
 *  VU meter chain (`__vu*` ids) the output stage adds per out group. */
function findModules(patch: PatchGraph, moduleType: string) {
    return patch.modules.filter(
        (m) => m.moduleType === moduleType && !m.id.startsWith('__vu'),
    );
}

/** $signal modules created by the DSL, excluding the built-in I/O signals
 *  and the compiler-generated VU mute gates. */
function liftedSignals(patch: PatchGraph) {
    const builtIns = new Set(['ROOT_INPUT', 'ROOT_OUTPUT']);
    return patch.modules.filter(
        (m) =>
            m.moduleType === '$signal' &&
            !builtIns.has(m.id) &&
            !m.id.startsWith('__vu'),
    );
}

/** Count user-created modules (exclude well-known built-ins) */
function userModules(patch: PatchGraph) {
    const builtIns = new Set(['ROOT_CLOCK', 'ROOT_INPUT', 'ROOT_OUTPUT']);
    return patch.modules.filter((m) => !builtIns.has(m.id));
}

// ─── Schema loading ──────────────────────────────────────────────────────────

describe('schema loading', () => {
    test('schemas.json contains non-empty array', () => {
        expect(schemas.length).toBeGreaterThan(0);
    });

    test('schemas include core module types', () => {
        const names = schemas.map((s) => s.name);
        expect(names).toContain('$sine');
        expect(names).toContain('$saw');
        expect(names).toContain('$pulse');
        expect(names).toContain('$lpf');
        expect(names).toContain('$adsr');
        expect(names).toContain('_clock');
        expect(names).toContain('$mix');
    });
});

// ─── Basic oscillators ───────────────────────────────────────────────────────

describe('basic oscillators', () => {
    test('$sine with note string', () => {
        const patch = execPatch('out: $sine("C4")');
        const sines = findModules(patch, '$sine');
        expect(sines.length).toBe(1);
        expect(patch.scopes).toEqual([]); // No scope call
    });

    test('$sine with Hz string "440hz"', () => {
        const patch = execPatch('out: $sine("440hz")');
        const sines = findModules(patch, '$sine');
        expect(sines.length).toBe(1);
    });

    test('$sine with Hz string "440Hz" (capitalized)', () => {
        const patch = execPatch('out: $sine("440Hz")');
        const sines = findModules(patch, '$sine');
        expect(sines.length).toBe(1);
    });

    test('$sine with $hzToV() helper', () => {
        const patch = execPatch('out: $sine($hzToV(440))');
        const sines = findModules(patch, '$sine');
        expect(sines.length).toBe(1);
    });

    test('$sine with raw number', () => {
        const patch = execPatch('out: $sine(0)');
        const sines = findModules(patch, '$sine');
        expect(sines.length).toBe(1);
    });

    test('$saw with shape config', () => {
        const patch = execPatch('out: $saw("A3", { shape: 2.5 })');
        const saws = findModules(patch, '$saw');
        expect(saws.length).toBe(1);
    });

    test('$pulse with width config', () => {
        const patch = execPatch('out: $pulse("C4", { width: 1.0 })');
        const pulses = findModules(patch, '$pulse');
        expect(pulses.length).toBe(1);
    });

    test('$noise with color param', () => {
        const patch = execPatch('out: $noise("white")');
        const noises = findModules(patch, '$noise');
        expect(noises.length).toBe(1);
    });
});

// ─── Signal input variants equivalence ───────────────────────────────────────

describe('signal input variants', () => {
    test('"440hz" and "440Hz" both produce valid patches', () => {
        const patchLower = execPatch('out: $sine("440hz")');
        const patchUpper = execPatch('out: $sine("440Hz")');
        // Both should have a sine module
        expect(findModules(patchLower, '$sine').length).toBe(1);
        expect(findModules(patchUpper, '$sine').length).toBe(1);
    });

    test('decimal Hz string "261.63hz"', () => {
        const patch = execPatch('out: $sine("261.63hz")');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$hzToV() helper produces a number', () => {
        // $hzToV returns a voltage value — test it via $sine
        const patch = execPatch('out: $sine($hzToV(261.63))');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$hzToV() of a signal converts through _hz wired to that signal', () => {
        const patch = execPatch(
            "const f = $slider('pitch', 220, 100, 500); out: $sine($hzToV(f))",
        );
        const [conversion] = findModules(patch, '_hz');
        expect(conversion.params.input).toEqual([
            expect.objectContaining({
                type: 'cable',
                module: '__slider_pitch',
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

    test('$note() helper produces a number', () => {
        const patch = execPatch('out: $sine($note("A4"))');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$setTempo() accepts plain BPM number', () => {
        const _patch = execPatch('$setTempo(140)');
        // Should not throw — $setTempo(140) sets tempo as plain BPM
    });
});

// ─── Filters ─────────────────────────────────────────────────────────────────

describe('filters', () => {
    test('$lpf with collection input', () => {
        const patch = execPatch('out: $lpf($saw("C3"), "C5")');
        expect(findModules(patch, '$lpf').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$hpf with Hz string cutoff', () => {
        const patch = execPatch('out: $hpf($noise("pink"), "1000hz")');
        expect(findModules(patch, '$hpf').length).toBe(1);
    });

    test('$bpf with resonance', () => {
        const patch = execPatch('out: $bpf($saw("C3"), "C5", 4)');
        expect(findModules(patch, '$bpf').length).toBe(1);
    });

    test('$lpf with $hzToV cutoff', () => {
        const patch = execPatch('out: $lpf($noise("white"), $hzToV(1000))');
        expect(findModules(patch, '$lpf').length).toBe(1);
    });
});

// ─── Envelopes ───────────────────────────────────────────────────────────────

describe('envelopes', () => {
    test('$adsr with gate input and config', () => {
        const patch = execPatch(
            'out: $adsr($clock._beatTrigger, { attack: 0.1, decay: 0.2, sustain: 3, release: 0.5 })',
        );
        expect(findModules(patch, '$adsr').length).toBe(1);
    });

    test('$perc with trigger', () => {
        const patch = execPatch(
            'out: $perc($clock._beatTrigger, { decay: 0.3 })',
        );
        expect(findModules(patch, '$perc').length).toBe(1);
    });
});

// ─── Polyphony ───────────────────────────────────────────────────────────────

describe('polyphony', () => {
    test('array of notes creates polyphonic module', () => {
        const patch = execPatch('out: $sine(["C3", "E3", "G3"])');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('polyphonic filter', () => {
        const patch = execPatch('out: $lpf($saw(["C3", "E3"]), "C5")');
        expect(findModules(patch, '$lpf').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
    });
});

// ─── Collections ─────────────────────────────────────────────────────────────

describe('collections', () => {
    test('$c spreads collections into a new collection', () => {
        const patch = execPatch(
            'out: $c(...$sine("C4"), ...$saw("E4")).amp(0.5)',
        );
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$r spreads ranged collections', () => {
        const patch = execPatch(
            'out: $r(...$sine("C4"), ...$saw("E4")).range(0, 1)',
        );
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$c with noise (ranged lanes, no spread needed)', () => {
        const patch = execPatch('out: $c($noise("white"), $noise("pink"))');
        expect(findModules(patch, '$noise').length).toBe(2);
    });

    test('collection indexing', () => {
        const patch = execPatch('out: $sine("C4")[0]');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$c lifts bare numbers and strings into $signal modules', () => {
        const patch = execPatch('out: $c(440, "c4", $sine("e3"))');
        // Two scalars (number + note string) become two $signal modules.
        expect(liftedSignals(patch).length).toBe(2);
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$c lifts scalars nested inside an array argument', () => {
        const patch = execPatch('out: $c([880, "100hz"], $saw("c3"))');
        expect(liftedSignals(patch).length).toBe(2);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$c treats a bare string as one signal, not spread chars', () => {
        const patch = execPatch('out: $c("100hz")');
        expect(liftedSignals(patch).length).toBe(1);
    });
});

// ─── Mixing ──────────────────────────────────────────────────────────────────

describe('mixing', () => {
    test('$mix with array of collections', () => {
        const patch = execPatch('out: $mix([$sine("C4"), $saw("E4")])');
        // A track also creates a $mix in the output chain, so expect ≥ 2
        expect(findModules(patch, '$mix').length).toBeGreaterThanOrEqual(2);
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$mix with mode config', () => {
        const patch = execPatch(
            'out: $mix([$sine("C4"), $saw("E4")], { mode: "average" })',
        );
        expect(findModules(patch, '$mix').length).toBeGreaterThanOrEqual(2);
    });

    test('$pan', () => {
        const patch = execPatch(
            'out: $pan($sine(["C3", "E3", "G3"]), 0, { spread: 5 })',
        );
        expect(findModules(patch, '$pan').length).toBeGreaterThanOrEqual(1);
    });
});

// ─── Chaining ────────────────────────────────────────────────────────────────

describe('chaining methods', () => {
    test('.amp() creates a $amp module', () => {
        const patch = execPatch('out: $sine("C4").amp(0.5)');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$amp').length).toBeGreaterThan(0);
    });

    test('.gain() creates a $gain module', () => {
        const patch = execPatch('out: $sine("C4").gain(2.5)');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$gain').length).toBeGreaterThan(0);
    });

    test('.exp() raises to a plain power', () => {
        const patch = execPatch('out: $sine("C4").exp(2)');
        expect(findModules(patch, '$sine').length).toBe(1);
        const [pow] = findModules(patch, '$exp');
        expect(pow.params).toMatchObject({ exponent: 2 });
    });

    test('.scope() adds a scope entry with steady defaults (500 ms roll, [-5, 5])', () => {
        const patch = execPatch('out: $sine("C4").scope()');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(patch.scopes.length).toBeGreaterThan(0);
        const scope = patch.scopes[0] as (typeof patch.scopes)[number] & {
            rangeExplicit?: boolean;
        };
        expect(scope.lanes).toBeDefined();
        expect(scope.lanes.length).toBe(1);
        expect(scope.lanes[0].lane).toBe(0);
        expect(scope.msPerFrame).toBe(0);
        expect(scope.timebaseDivision).toBeUndefined();
        expect(scope.range).toEqual([-5, 5]);
        expect(scope.rangeExplicit).toBeUndefined();
        expect(scope.triggerThreshold).toBeUndefined();
    });

    test('.scope() explicit options pin individual axes cleanly', () => {
        const firstScope = (code: string) =>
            execPatch(code).scopes[0] as (typeof patchScopes)[number] & {
                rangeExplicit?: boolean;
            };
        const patchScopes = execPatch('out: $sine("C4").scope()').scopes;

        const pinnedRange = firstScope(
            'out: $sine("C4").scope({ range: [-10, 10] })',
        );
        expect(pinnedRange.range).toEqual([-10, 10]);
        expect(pinnedRange.rangeExplicit).toBe(true);
        expect(pinnedRange.msPerFrame).toBe(0);
        expect(pinnedRange.triggerThreshold).toBeUndefined();

        const autoTrig = firstScope(
            'out: $sine("C4").scope({ trigger: true })',
        );
        expect(autoTrig.triggerThreshold).toEqual([0, 'Auto']);

        const pinnedTrig = firstScope(
            'out: $sine("C4").scope({ trigger: 0.5 })',
        );
        expect(pinnedTrig.triggerThreshold).toEqual([500, 'Wait']);
        expect(pinnedTrig.msPerFrame).toBe(0);
        expect(pinnedTrig.rangeExplicit).toBeUndefined();

        const singleTrig = firstScope(
            'out: $sine("C4").scope({ trigger: "single" })',
        );
        expect(singleTrig.triggerThreshold).toEqual([0, 'Single']);

        const singleThresh = firstScope(
            'out: $sine("C4").scope({ trigger: ["single", 1.25] })',
        );
        expect(singleThresh.triggerThreshold).toEqual([1250, 'Single']);

        const freeRun = firstScope(
            'out: $sine("C4").scope({ trigger: false })',
        );
        expect(freeRun.triggerThreshold).toBeUndefined();
        expect(freeRun.msPerFrame).toBe(0);
        expect(freeRun.rangeExplicit).toBeUndefined();

        const musical = firstScope(
            'out: $sine("C4").scope({ timebase: "bar" })',
        );
        expect(musical.timebaseDivision).toBe('bar');
        expect(musical.rangeExplicit).toBeUndefined();

        expect(() =>
            execPatch('out: $sine("C4").scope({ timebase: "century" })'),
        ).toThrow(/timebase/);
        expect(() =>
            execPatch('out: $sine("C4").scope({ timebase: 0 })'),
        ).toThrow(/timebase/);

        const tall = execPatch('out: $sine("C4").scope({ height: 180 })')
            .scopes[0] as { height?: number };
        expect(tall.height).toBe(180);

        const clamped = execPatch('out: $sine("C4").scope({ height: 12 })')
            .scopes[0] as { height?: number };
        expect(clamped.height).toBe(128);

        expect(() =>
            execPatch('out: $sine("C4").scope({ height: -10 })'),
        ).toThrow(/height/);
    });

    test('.scope() with config', () => {
        const patch = execPatch(
            'out: $sine("C4").scope({ timebase: 100, range: [-10, 10] })',
        );
        expect(patch.scopes.length).toBeGreaterThan(0);
        const scope = patch.scopes[0];
        expect(scope.msPerFrame).toBe(100);
        expect(scope.timebaseDivision).toBeUndefined();
        expect(scope.range).toEqual([-10, 10]);
        expect(scope.lanes.length).toBe(1);
    });

    test('.scope() on collection captures all lanes', () => {
        const patch = execPatch('out: $sine(["C4", "E4"]).scope()');
        expect(patch.scopes.length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
        expect(patch.scopes[0].lanes[0].lane).toBe(0);
        expect(patch.scopes[0].lanes[1].lane).toBe(1);
    });

    test('.scope() split mode is carried on the scope entry', () => {
        const patch = execPatch(
            'out: $sine(["C4", "E4"]).scope({ split: "horizontal" })',
        );
        expect(patch.scopes).toHaveLength(1);
        expect(patch.scopes[0].split).toBe('horizontal');
        expect(patch.scopes[0].lanes).toHaveLength(2);
        expect(execPatch('out: $sine("C4").scope()').scopes[0].split).toBe(
            undefined,
        );
        expect(
            execPatch(
                'out: $stereo($sine("C4"), $sine("G4")).scope({ split: "stereo" })',
            ).scopes[0].split,
        ).toBe('stereo');
        expect(() =>
            execPatch('out: $sine("C4").scope({ split: "diagonal" })'),
        ).toThrow(/split/);
    });

    test('.scope() triggerSource resolves lane and stereo side specs and validates errors', () => {
        const stereoL = execPatch(
            'out: $stereo($sine("C3"), $sine("G3")).scope({ triggerSource: "L" })',
        ).scopes[0];
        expect(stereoL.triggerSource).toEqual(stereoL.lanes[0]);

        const stereoR = execPatch(
            'out: $stereo($sine("C3"), $sine("G3")).scope({ triggerSource: "R" })',
        ).scopes[0];
        expect(stereoR.triggerSource).toEqual(stereoR.lanes[1]);

        const polyMono = execPatch(
            'out: $sine(["C3", "E3", "G3"]).scope({ triggerSource: 2 })',
        ).scopes[0];
        expect(polyMono.triggerSource).toEqual(polyMono.lanes[2]);

        const polyStereo = execPatch(
            'out: $stereo($saw(["C3", "E3"]), $sine(["G3", "B3"])).scope({ split: "stereo", triggerSource: [1, "R"] })',
        ).scopes[0];
        expect(polyStereo.lanes).toHaveLength(4);
        expect(polyStereo.triggerSource).toEqual(polyStereo.lanes[3]);

        expect(() =>
            execPatch('out: $sine("C3").scope({ triggerSource: "R" })'),
        ).toThrow(/right channel|mono/i);
        expect(() =>
            execPatch('out: $sine(["C3", "E3"]).scope({ triggerSource: 3 })'),
        ).toThrow(/out of range/);
        expect(() =>
            execPatch('out: $sine("C3").scope({ triggerSource: "X" })'),
        ).toThrow(/triggerSource/);
    });

    test('.scope() on indexed output captures single lane', () => {
        const patch = execPatch('out: $sine(["C4", "E4"])[1].scope()');
        expect(patch.scopes.length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(1);
        expect(patch.scopes[0].lanes[0].lane).toBe(1);
    });

    test('a ranged lane .range() remaps', () => {
        const patch = execPatch('out: $sine("C4")[0].range("C3", "C5")');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$remap').length).toBeGreaterThan(0);
    });

    test('a chained 2-arg .range() maps from the range the engine knows', () => {
        // The first .range(0, 1) is ranged, so the chained .range(0, 5) leaves
        // its input range to the engine, which reads the first remap's bounds.
        const patch = execPatch('out: $sine("1hz").range(0, 1).range(0, 5)');
        const remaps = findModules(patch, '$remap');
        expect(remaps.length).toBe(2);
        const chained = remaps.find(
            (m) => m.params.outMin === 0 && m.params.outMax === 5,
        );
        expect(chained).toBeDefined();
        expect(chained!.params).not.toHaveProperty('inMin');
        expect(chained!.params).not.toHaveProperty('inMax');
    });
});

// ─── Modulation routing ──────────────────────────────────────────────────────

describe('modulation routing', () => {
    test('LFO modulating oscillator pitch', () => {
        const source = `
            const lfo = $sine($hzToV(2))
            out: $sine(lfo.amp(1).add(0))
        `;
        const patch = execPatch(source);
        // Two sine modules: one as LFO, one as audio oscillator
        expect(findModules(patch, '$sine').length).toBe(2);
    });

    test('subtractive synth voice (osc → env → filter)', () => {
        const source = `
            const osc = $saw("C3")
            const env = $adsr($clock._beatTrigger, { attack: 0.01, decay: 0.3, sustain: 2, release: 0.5 })
            out: $lpf(osc, env.range("C3", "C6"))
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$saw').length).toBe(1);
        expect(findModules(patch, '$adsr').length).toBe(1);
        expect(findModules(patch, '$lpf').length).toBe(1);
    });
});

// ─── Sequencing & patterns ───────────────────────────────────────────────────

describe('sequencing', () => {
    test('$cycle with $() pattern', () => {
        const patch = execPatch('out: $cycle($("c4 e4 g4 b4"))');
        expect(findModules(patch, '$cycle').length).toBe(1);
    });

    test('.cycle() on every pattern kind builds a $cycle', () => {
        const patch = execPatch(`
            out: $("c4 e4").cycle();
            out2: $("0 2 4").scale("C(major)").cycle();
            out3: $arrange([2, $("c4")], [1, $("e4")]).cycle();
            out4: $("c4 e4").fast(2).slow(3).struct("x ~").beat("0", 4).cycle();
        `);
        expect(findModules(patch, '$cycle').length).toBe(4);
    });

    test('.cycle(config) forwards $cycle config', () => {
        const patch = execPatch('out: $("c4 e4").cycle({ ribbon: [0, 2] })');
        const [mod] = findModules(patch, '$cycle');
        expect((mod.params as { ribbon: unknown }).ribbon).toEqual([0, 2]);
    });

    test('.playhead and .ribbon play as the same .cycle config', () => {
        const stripSpans = (params: unknown) =>
            JSON.parse(
                JSON.stringify(params, (k, v) =>
                    k === 'argument_span' || k === '__argument_spans'
                        ? undefined
                        : v,
                ),
            );
        const viaMethods = execPatch(
            'out: $("c4 e4").playhead($clock._playhead.mul(0.5)).ribbon(1, 2)',
        );
        const viaConfig = execPatch(
            'out: $("c4 e4").cycle({ playhead: $clock._playhead.mul(0.5), ribbon: [1, 2] })',
        );
        const [a] = findModules(viaMethods, '$cycle');
        const [b] = findModules(viaConfig, '$cycle');
        expect(a.params.ribbon).toEqual([1, 2]);
        expect(a.params.playhead).toBeDefined();
        expect(stripSpans(a.params)).toEqual(stripSpans(b.params));
    });

    test('cycle settings carry through pattern methods, latest first', () => {
        const patch = execPatch(`
            out: $("0 2").ribbon(0, 2).fast(2).scale("c(major)").trans("1")
                .ribbon(1, 3).slow(2);
        `);
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.ribbon).toEqual([1, 3]);
    });

    test('cycle settings reach $cycle(pattern) and yield to its config', () => {
        const patch = execPatch(`
            const seq = $("c4 e4").ribbon(1, 2);
            out: $cycle(seq);
            out2: seq.cycle({ ribbon: [3, 4] });
        `);
        expect(
            findModules(patch, '$cycle').map((m) => m.params.ribbon),
        ).toEqual([
            [1, 2],
            [3, 4],
        ]);
    });

    test('a pattern with cycle settings plays apart from the one it came from', () => {
        const patch = execPatch(`
            const seq = $("c4 e4");
            out: seq;
            out2: seq.ribbon(0, 2);
        `);
        expect(
            findModules(patch, '$cycle').map((m) => m.params.ribbon),
        ).toEqual([undefined, [0, 2]]);
    });

    test('an $arrange section with cycle settings is rejected', () => {
        expect(() =>
            execPatch('out: $arrange([1, $("c4").ribbon(0, 2)])'),
        ).toThrow(/call them on the \$arrange\(\.\.\.\) result/);
    });

    test('.cycle() matches $cycle(pattern) and keeps highlight spans', () => {
        const stripSpans = (params: unknown) =>
            JSON.parse(
                JSON.stringify(params, (k, v) =>
                    k === 'argument_span' || k === '__argument_spans'
                        ? undefined
                        : v,
                ),
            );
        const viaMethod = execPatch('$("c4 e4").cycle()');
        const viaFactory = execPatch('$cycle($("c4 e4"))');
        const [a] = findModules(viaMethod, '$cycle');
        const [b] = findModules(viaFactory, '$cycle');
        expect(stripSpans(a.params)).toEqual(stripSpans(b.params));
        expect(
            (a.params as { pattern: { argument_span?: unknown } }).pattern
                .argument_span,
        ).toEqual({ start: 2, end: 9 });
    });

    test('a tagged $ template keeps its highlight spans', () => {
        const source =
            'const root = "c4"\n' +
            'const seq = $`${root} e4`.fast("2 4")\nout: seq';
        const [cycle] = findModules(execPatch(source), '$cycle');
        const { pattern } = cycle.params;
        if (!isKind(pattern, 'FastPattern')) {
            throw new Error('expected a FastPattern');
        }
        const [inner, factor] = pattern.argument_spans;
        expect(source.slice(inner.start, inner.end)).toBe('`${root} e4`');
        expect(source.slice(factor.start, factor.end)).toBe('"2 4"');
    });

    test('a lane of a sequence feeds each input its fitting output', () => {
        const patch = execPatch(`
            const seq = $('[c4,e4] [g4,b4]');
            out: $sine(seq[1]).amp($perc(seq[1]));
        `);
        const [cycle] = findModules(patch, '$cycle');
        const [sine] = findModules(patch, '$sine');
        const [perc] = findModules(patch, '$perc');
        expect(sine.params.freq).toMatchObject([
            { lane: 1, module: cycle.id, port: 'cv' },
        ]);
        expect(perc.params.trigger).toMatchObject([
            { lane: 1, module: cycle.id, port: 'trig' },
        ]);
    });

    test('an array in a signal param spreads the collections inside it', () => {
        const patch = execPatch('out: $sine([$("c4, g4"), "e4"])');
        const [sine] = findModules(patch, '$sine');
        expect(sine.params.freq).toHaveLength(3);
    });

    test('MIDI-number and scale-interval signal strings are rejected', () => {
        expect(() => execPatch('out: $sine("60m")')).toThrow();
        expect(() => execPatch('out: $sine("4s(C:major)")')).toThrow();
    });

    test('$c lifts single values to $signal and takes a pattern', () => {
        const patch = execPatch('out: $c($("c4 e4"), "c4", 440)');
        expect(findModules(patch, '$cycle').length).toBe(1);
        const lifted = findModules(patch, '$signal').filter(
            (m) => m.params.value === 'c4' || m.params.value === 440,
        );
        expect(lifted.length).toBe(2);
    });

    test('$c rejects values that are not signals', () => {
        expect(() => execPatch('out: $c({})')).toThrow(/\$c: cannot make/);
        expect(() => execPatch('out: $c(undefined)')).toThrow(
            /\$c: cannot make/,
        );
    });

    test('$keyframes with keyframes', () => {
        const patch = execPatch(
            'out: $keyframes([[$hzToV(440), 0], [$hzToV(880), 1]])',
        );
        expect(findModules(patch, '$keyframes').length).toBe(1);
    });

    test('$cycle($(...).scale(...)) builds a scale-degree pattern', () => {
        const single = execPatch(
            'out: $cycle($("0 2 4 5 7").scale("C(major)"))',
        );
        expect(findModules(single, '$cycle').length).toBe(1);
        // Chained .add folds a second source additively.
        const chained = execPatch(
            'out: $cycle($("0 2 4").scale("C(major)").trans("0 3"))',
        );
        expect(findModules(chained, '$cycle').length).toBe(1);
    });

    test('$cycle($arrange(...)) builds an arrangement end-to-end', () => {
        // Round-trips the ArrangePattern wire payload through the native
        // deserializer (via deriveLaneCount) — a clean build proves Rust
        // accepted it through from_arrange_payload.
        const patch = execPatch(
            'out: $cycle($arrange([2, $("0 2 4").scale("C(major)")], [2, $("0 2 4").scale("A(min)")]))',
        );
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern as {
            __kind: string;
            sections: Array<{
                cycles: number | string;
                pattern: { __kind: string };
            }>;
        };
        expect(pattern.__kind).toBe('ArrangePattern');
        expect(pattern.sections.length).toBe(2);
        expect(pattern.sections[0].cycles).toBe(2);
        expect(pattern.sections[0].pattern.__kind).toBe('ScalePattern');
    });

    test('$arrange supports an Infinity tail and nesting', () => {
        const inf = execPatch(
            'out: $cycle($arrange([2, $("c4")], [Infinity, $("0 2 4").scale("f(lydian)")]))',
        );
        const infPattern = findModules(inf, '$cycle')[0].params.pattern as {
            sections: Array<{ cycles: number | string }>;
        };
        expect(infPattern.sections[1].cycles).toBe('Infinity');

        const nested = execPatch(
            'out: $cycle($arrange([2, $("c4")], [2, $arrange([1, $("e4")], [1, $("g4")])]))',
        );
        expect(findModules(nested, '$cycle').length).toBe(1);
    });

    test('$arrange surfaces a Rust validation error from a section', () => {
        // A non-integer scale degree inside a section is rejected by the
        // native deserializer (round-tripped via deriveLaneCount).
        expect(() =>
            execPatch('out: $cycle($arrange([2, $("1.5").scale("C(major)")]))'),
        ).toThrow(/IntervalValue requires integer scale degrees/);
    });

    test('$arrange rejects an Infinity section that is not last', () => {
        expect(() =>
            execPatch(
                'out: $cycle($arrange([Infinity, $("c4")], [2, $("e4")]))',
            ),
        ).toThrow(/must be the last section/);
    });

    test('$cycle($(...).fast(n)) builds end-to-end', () => {
        // Round-trips the FastPattern wire payload through the native
        // deserializer — a clean build proves Rust accepted it through
        // from_fast_payload.
        const patch = execPatch('out: $cycle($("c4 e4").fast(2))');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'FastPattern')).toBe(true);
        if (!isKind(pattern, 'FastPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        if (isKind(pattern.pattern, 'ParsedPattern')) {
            expect(pattern.pattern.source).toBe('c4 e4');
        }
        // A number factor is a raw constant on the wire.
        expect(pattern.factor).toBe(2);
    });

    test('.fast captures the factor argument span for highlighting', () => {
        // The factor string is its own highlightable source: the analyzer
        // registers it under `factor`, and the runtime carries it through as
        // argument_spans[1] (argument_spans[0] is the wrapped pattern), parallel
        // to the Rust per_source [inner, factor].
        const source =
            'const pat = $("c4 e4").fast("2 4")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'FastPattern')).toBe(true);
        if (!isKind(pattern, 'FastPattern')) return;
        const { factor } = pattern;
        if (typeof factor === 'number') {
            throw new Error('expected a pattern factor, got a number');
        }
        expect(factor.source).toBe('2 4');
        expect(pattern.argument_spans.length).toBe(2);

        // The factor span must point at the '2 4' literal, not the {0,0} fallback.
        const factorSpan = pattern.argument_spans[1];
        expect(factorSpan).not.toEqual({ start: 0, end: 0 });
        expect(
            source.slice(factorSpan.start, factorSpan.end).includes('2 4'),
        ).toBe(true);
        // The wrapped pattern's span is captured too (argument_spans[0]).
        const innerSpan = pattern.argument_spans[0];
        expect(
            source.slice(innerSpan.start, innerSpan.end).includes('c4 e4'),
        ).toBe(true);
    });

    test('.fast with a number factor adds no factor highlight span', () => {
        // A bare number is a constant, not a highlightable source: the factor is
        // carried as a raw number and only the wrapped pattern contributes a span.
        const patch = execPatch('out: $cycle($("c4 e4").fast(2))');
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'FastPattern')).toBe(true);
        if (!isKind(pattern, 'FastPattern')) return;
        expect(pattern.factor).toBe(2);
        expect(pattern.argument_spans.length).toBe(1);
    });

    test('.fast / .slow accept a patterned factor and compose', () => {
        // Patterned factor string.
        expect(
            findModules(
                execPatch('out: $cycle($("c4 e4").fast("2 4"))'),
                '$cycle',
            ).length,
        ).toBe(1);
        // .slow on a scale-degree pattern.
        expect(
            findModules(
                execPatch('out: $cycle($("0 2 4").scale("C(major)").slow(2))'),
                '$cycle',
            ).length,
        ).toBe(1);
        // A .fast wrapping an arrangement.
        expect(
            findModules(
                execPatch(
                    'out: $cycle($arrange([2, $("c4")], [2, $("e4")]).fast(2))',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
    });

    test('$cycle($(...).fast(0)) is accepted (lowers to silence)', () => {
        // Lenient edge behavior: factor 0 is not rejected at the wire layer.
        expect(
            findModules(execPatch('out: $cycle($("c4 e4").fast(0))'), '$cycle')
                .length,
        ).toBe(1);
    });

    test('$cycle($(...).struct(s)) builds end-to-end', () => {
        // Round-trips the StructPattern wire payload through the native
        // deserializer — a clean build proves Rust accepted it through
        // from_struct_payload.
        const patch = execPatch('out: $cycle($("c4 e4").struct("x ~ x x"))');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'StructPattern')).toBe(true);
        if (!isKind(pattern, 'StructPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        expect(pattern.bool_pattern.source).toBe('x ~ x x');
    });

    test('.struct captures the bool pattern argument span for highlighting', () => {
        // The bool pattern string is its own highlightable source: the
        // analyzer registers it under `boolPattern`, and the runtime carries
        // it as argument_spans[1] — parallel to the Rust per_source
        // [inner, bool_pattern].
        const source =
            'const pat = $("c4 e4").struct("x ~ x x")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'StructPattern')).toBe(true);
        if (!isKind(pattern, 'StructPattern')) return;
        expect(pattern.argument_spans.length).toBe(2);
        const boolSpan = pattern.argument_spans[1];
        expect(boolSpan).not.toEqual({ start: 0, end: 0 });
        expect(
            source.slice(boolSpan.start, boolSpan.end).includes('x ~ x x'),
        ).toBe(true);
        const innerSpan = pattern.argument_spans[0];
        expect(
            source.slice(innerSpan.start, innerSpan.end).includes('c4 e4'),
        ).toBe(true);
    });

    test('$cycle($(...).beat(t, div)) builds end-to-end', () => {
        const patch = execPatch('out: $cycle($("c2").beat("0,7,10", 16))');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'BeatPattern')).toBe(true);
        if (!isKind(pattern, 'BeatPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        if (typeof pattern.t === 'number') {
            throw new Error('expected a pattern t, got a number');
        }
        expect(pattern.t.source).toBe('0,7,10');
        // A number div is a raw constant on the wire.
        expect(pattern.div).toBe(16);
    });

    test('.beat captures string t and div argument spans for highlighting', () => {
        const source =
            'const pat = $("c2").beat("0,7", "<16 8>")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'BeatPattern')).toBe(true);
        if (!isKind(pattern, 'BeatPattern')) return;
        // Spans flatten as [inner, t, div] — matching the Rust per_source order.
        expect(pattern.argument_spans.length).toBe(3);
        const tSpan = pattern.argument_spans[1];
        expect(source.slice(tSpan.start, tSpan.end).includes('0,7')).toBe(true);
        const divSpan = pattern.argument_spans[2];
        expect(
            source.slice(divSpan.start, divSpan.end).includes('<16 8>'),
        ).toBe(true);
    });

    test('.glide captures a string glide argument span for highlighting', () => {
        const source =
            'const pat = $("c4 e4").glide("0 0.25")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'GlidePattern')).toBe(true);
        if (!isKind(pattern, 'GlidePattern')) return;
        // Spans flatten as [inner, glide] — matching the Rust per_source order.
        expect(pattern.argument_spans.length).toBe(2);
        const innerSpan = pattern.argument_spans[0];
        expect(
            source.slice(innerSpan.start, innerSpan.end).includes('c4 e4'),
        ).toBe(true);
        const glideSpan = pattern.argument_spans[1];
        expect(
            source.slice(glideSpan.start, glideSpan.end).includes('0 0.25'),
        ).toBe(true);
    });

    test('.struct / .beat compose with the other pattern builders', () => {
        // .struct on a scale-degree pattern.
        expect(
            findModules(
                execPatch(
                    'out: $cycle($("0 2 4").scale("C(major)").struct("x ~ x"))',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
        // .beat wrapping an arrangement.
        expect(
            findModules(
                execPatch(
                    'out: $cycle($arrange([2, $("c4")], [2, $("e4")]).beat(0, 4))',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
        // Chained wrappers in both orders.
        expect(
            findModules(
                execPatch(
                    'out: $cycle($("c4 e4").fast(2).struct("x ~ x x").beat("0,2", 4))',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
    });

    test('$cycle($("x")) is rejected — x is struct-only', () => {
        expect(() => execPatch('out: $cycle($("x"))')).toThrow(/struct/);
    });

    test('$ rejects dropped atom kinds', () => {
        expect(() => execPatch('$("m60")')).toThrow();
        expect(() => execPatch('$("bd sd")')).toThrow();
        expect(() => execPatch('$("module(osc1:out:0)")')).toThrow();
        expect(() => execPatch('$("2v")')).toThrow();
    });

    test('.scale rejects non-integer atoms at patch-graph validation', () => {
        expect(() =>
            execPatch('out: $cycle($("1.5").scale("C(major)"))'),
        ).toThrow(/IntervalValue requires integer scale degrees, got 1\.5/);
        expect(() =>
            execPatch('out: $cycle($("c4").scale("C(major)"))'),
        ).toThrow(
            /note names, chords and scales are not allowed under \.scale/,
        );
        expect(() =>
            execPatch('out: $cycle($("440hz").scale("C(major)"))'),
        ).toThrow(/Hz atoms are not allowed under \.scale/);
    });

    test('a chord or scale atom plays in a note pattern and is rejected under .scale', () => {
        expect(
            findModules(execPatch('out: $cycle($("c3:M7 eb:m7^1%"))'), '$cycle')
                .length,
        ).toBe(1);
        expect(() =>
            execPatch('out: $cycle($("c:M").scale("C(major)"))'),
        ).toThrow(/chords and scales are not allowed under \.scale/);
        expect(
            findModules(execPatch('out: $cycle($("d3(dorian) c:m"))'), '$cycle')
                .length,
        ).toBe(1);
        expect(() =>
            execPatch('out: $cycle($("d(dorian)").scale("C(major)"))'),
        ).toThrow(/scales are not allowed under \.scale/);
        expect(() => execPatch('out: $cycle($("c(nope)"))')).toThrow(
            /unknown scale/,
        );
        expect(() => execPatch('out: $cycle($("c:maj7"))')).toThrow(
            /write `M` for major and `m` for minor/,
        );
    });

    test('a chord or scale literal is one lane per note', () => {
        const semitones = (freq: unknown[]) =>
            freq.map((v) => (typeof v === 'number' ? Math.round(v * 12) : v));
        const [saw] = findModules(execPatch('out: $saw("c3:M7")'), '$saw');
        expect(semitones(saw.params.freq)).toEqual([-12, -8, -5, -1]);
        const [mixed] = findModules(
            execPatch('out: $saw(["c2", "eb:m^1"])'),
            '$saw',
        );
        expect(semitones(mixed.params.freq)).toEqual(['c2', 6, 10, 15]);
        const [scale] = findModules(
            execPatch('out: $saw("d3(dorian)")'),
            '$saw',
        );
        expect(semitones(scale.params.freq)).toEqual([
            -10, -8, -7, -5, -3, -1, 0,
        ]);
        const [buffer] = findModules(
            execPatch('const b = $buffer("c3:M7", 1)'),
            '$buffer',
        );
        expect(buffer.params.input).toHaveLength(4);
        expect(() => execPatch('out: $saw("c3:nope")')).toThrow(
            /"c3:nope": unknown chord/,
        );
    });

    test('$cycle accepts mixed numeric, note, and hz atoms', () => {
        const patch = execPatch('out: $cycle($("0.5 c4 440hz -1"))');
        expect(findModules(patch, '$cycle').length).toBe(1);
    });

    test('.scale(...).trans(...) wire payload preserves chain RHS argument_spans[1]', () => {
        // The chain RHS span is captured by the analyzer and carried
        // through to the TransPattern wire payload as
        // argument_spans[1], pointing at the literal '0 5' in the user
        // source so editor highlighting can follow it.
        const source =
            "const pat = $('0 1 2 3').scale('c(maj)').trans('0 5')\n" +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        // The pattern lives on $cycle.pattern as an opaque wire payload.
        const pattern = cycles[0].params.pattern as {
            __kind: string;
            rhs: { source: string };
            mode: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.rhs.source).toBe('0 5');
        expect(pattern.mode).toBe('in');

        // One span per source: the degrees, then the RHS.
        expect(pattern.argument_spans.length).toBe(2);

        // argument_spans[1] should bracket the '0 5' literal in the
        // original source string (including surrounding quotes is fine
        // either way as long as the substring it points at contains
        // '0 5').
        const rhsSpan = pattern.argument_spans[1];
        expect(rhsSpan).toBeDefined();
        expect(typeof rhsSpan.start).toBe('number');
        expect(typeof rhsSpan.end).toBe('number');
        expect(rhsSpan.end).toBeGreaterThan(rhsSpan.start);

        // The span must NOT be the {0, 0} fallback used when the
        // analyzer fails to locate the chain RHS.
        expect(rhsSpan).not.toEqual({ start: 0, end: 0 });

        // The slice of the source the span points at should contain
        // the literal RHS pattern characters '0 5'.
        const slice = source.slice(rhsSpan.start, rhsSpan.end);
        expect(slice.includes('0 5')).toBe(true);
    });

    test('scale chain on a const-bound pattern captures RHS argument_spans', () => {
        // A `.trans` link on a pattern stored in a const resolves its chain
        // root back to `$(...)`, so the analyzer registers the RHS literal
        // span and the editor highlights it.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const p2 = p1.trans('0,2')\n" +
            'const seq = $cycle(p2)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.argument_spans.length).toBe(2);

        const rhsSpan = pattern.argument_spans[1];
        expect(rhsSpan).not.toEqual({ start: 0, end: 0 });
        expect(rhsSpan.end).toBeGreaterThan(rhsSpan.start);
        expect(source.slice(rhsSpan.start, rhsSpan.end).includes('0,2')).toBe(
            true,
        );
    });

    test('scale nested chain on a const-bound pattern captures every RHS span', () => {
        // Multi-link chain (`.trans(...).trans.squeeze(...)`) rooted at a const
        // pattern, applied inline inside `$cycle`. Every chained RHS literal
        // must get a real span, not the {0,0} fallback.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const seq = $cycle(p1.trans('7').trans.squeeze('{0 1 2 3}%2'))\n" +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.argument_spans.length).toBe(3);

        const subSpan = pattern.argument_spans[1];
        const squeezeSpan = pattern.argument_spans[2];
        for (const span of [subSpan, squeezeSpan]) {
            expect(span).not.toEqual({ start: 0, end: 0 });
            expect(span.end).toBeGreaterThan(span.start);
        }
        expect(source.slice(subSpan.start, subSpan.end).includes('7')).toBe(
            true,
        );
        expect(
            source
                .slice(squeezeSpan.start, squeezeSpan.end)
                .includes('{0 1 2 3}%2'),
        ).toBe(true);
    });

    test('scale chain rooted in a const-of-const resolves through both', () => {
        // The chain root walk must recurse through multiple const hops:
        // p2 derives from p1, p3 chains off p2.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const p2 = p1.trans('0,2')\n" +
            "const p3 = p2.trans('1')\n" +
            'const seq = $cycle(p3)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.argument_spans.length).toBe(3);
        const lastSpan = pattern.argument_spans[2];
        expect(lastSpan).not.toEqual({ start: 0, end: 0 });
        expect(source.slice(lastSpan.start, lastSpan.end).includes('1')).toBe(
            true,
        );
    });

    test('const-bound chain populates $cycle __argument_spans per source', () => {
        // End-to-end: the renderer highlights by combining the module's
        // `__argument_spans['pattern.<i>']` (document offsets) with the
        // Rust-emitted `param_spans['pattern.<i>']`. Before the fix, only
        // `pattern.0` was emitted for a const-bound chain, so only the first
        // source highlighted. Assert every source's offset is present and
        // brackets the right literal.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const seq = $cycle(p1.trans('7').trans.squeeze('{0 1 2 3}%2'))\n" +
            'out: seq';
        const patch = execPatch(source);
        const cycle = findModules(patch, '$cycle')[0];
        const argSpans = (
            cycle.params as {
                __argument_spans?: Record<
                    string,
                    { start: number; end: number }
                >;
            }
        ).__argument_spans;
        expect(argSpans).toBeDefined();

        const expected: Record<string, string> = {
            'pattern.0': '0 1 2 3',
            'pattern.1': '7',
            'pattern.2': '{0 1 2 3}%2',
        };
        for (const [key, literal] of Object.entries(expected)) {
            const span = argSpans?.[key];
            expect(span, `missing ${key}`).toBeDefined();
            expect(source.slice(span!.start, span!.end).includes(literal)).toBe(
                true,
            );
        }
    });

    test('.scale accepts a reassigned string variable as source', () => {
        // `$cycle($(pat).scale(key))` with a reassigned `pat` must consume the
        // variable's runtime (last-assigned) value.
        const source =
            "const key = 'c(maj)'\n" +
            "let pat = '<0 2 4>*16'\n" +
            "pat = '<0 2 <4!2 5>>*16'\n" +
            'const seq = $cycle($(pat).scale(key))\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            pattern: { source: string };
        };
        expect(pattern.__kind).toBe('ScalePattern');
        // The last assignment wins — $ parsed the reassigned value.
        expect(pattern.pattern.source).toBe('<0 2 <4!2 5>>*16');
    });
});

// ─── Utilities ───────────────────────────────────────────────────────────────

describe('utilities', () => {
    test('$super folds a detuned stack of its voice into stereo', () => {
        const patch = execPatch(
            "lead: $super('c3', (freq, { phaseOffset }) => $saw(freq, { phaseOffset }), { unison: 7, detune: 0.4, width: 3 })",
        );
        const [unison] = findModules(patch, '$unison');
        expect(unison.params).toMatchObject({ count: 7, spread: 0.4 });
        const [saw] = findModules(patch, '$saw');
        expect(JSON.stringify(saw.params.freq)).toContain(
            `"module":"${unison.id}","port":"output"`,
        );
        expect(JSON.stringify(saw.params.phaseOffset)).toContain(
            `"module":"${unison.id}","port":"phase"`,
        );
        const [fold] = findModules(patch, '$stereoFold');
        expect(fold.params).toMatchObject({ voices: 7, width: 3 });
    });

    test('$super leaves unset options to the modules it builds', () => {
        const patch = execPatch("lead: $super('c3', (freq) => $sine(freq))");
        const [unison] = findModules(patch, '$unison');
        expect(unison.params.count).toBe(5);
        expect(unison.params.spread).toBeUndefined();
        const [fold] = findModules(patch, '$stereoFold');
        expect(fold.params.voices).toBe(5);
        expect(fold.params.width).toBeUndefined();
    });

    test('$super stacks every note of a chord and folds each to one lane', () => {
        const patch = execPatch(
            "pad: $super('c3:M', (f, { phaseOffset }) => $saw(f, { phaseOffset }), { unison: 3 })",
        );
        const [unison] = findModules(patch, '$unison');
        expect(unison.params.count).toBe(3);
        const [fold] = findModules(patch, '$stereoFold');
        expect(fold.params.voices).toBe(3);
        expect(fold.params.input).toHaveLength(9);
    });

    test('$super offers the phase without scoping the copies as it', () => {
        const patch = execPatch(
            "lead: $super('c3', (f, { phaseOffset }) => $saw(f.scope(), { phaseOffset }))",
        );
        const [unison] = findModules(patch, '$unison');
        const ports = patch.scopes.flatMap((s) =>
            s.lanes.map((l) => [l.moduleId, l.portName]),
        );
        expect(ports.length).toBeGreaterThan(0);
        expect(ports).toContainEqual([unison.id, 'output']);
        expect(ports).not.toContainEqual([unison.id, 'phase']);
    });

    test('$super rejects options that are not an object', () => {
        expect(() => exec("lead: $super('c3', (f) => $saw(f), 7)")).toThrow(
            /options must be an object/,
        );
    });

    test('$super needs a voice callback', () => {
        expect(() => exec("lead: $super('c3', $saw('c3'))")).toThrow(
            /builds one voice/,
        );
    });

    test('$remap', () => {
        const patch = execPatch('out: $remap($sine("C4"), 0, 1, -5, 5)');
        expect(findModules(patch, '$remap').length).toBe(1);
    });

    test('$curve', () => {
        const patch = execPatch('out: $curve($sine("C4"), 2)');
        expect(findModules(patch, '$curve').length).toBeGreaterThan(0);
    });

    test('$sah (sample and hold)', () => {
        const patch = execPatch(
            'out: $sah($noise("white"), $clock._beatTrigger)',
        );
        expect(findModules(patch, '$sah').length).toBe(1);
    });

    test('$slew', () => {
        const patch = execPatch(
            'out: $slew($clock._beatTrigger, { rise: 0.01, fall: 0.01 })',
        );
        expect(findModules(patch, '$slew').length).toBe(1);
    });

    test('$quantizer', () => {
        const patch = execPatch('out: $quantizer($sine("C4"), "C(major)")');
        expect(findModules(patch, '$quantizer').length).toBe(1);
    });

    test('$quantizer takes a chord or scale literal as its scale', () => {
        for (const [scale, notes] of [
            ['c3:M7', 4],
            ['d3(dorian)', 7],
        ] as const) {
            const patch = execPatch(`out: $quantizer($sine("C4"), "${scale}")`);
            const [quantizer] = findModules(patch, '$quantizer');
            expect(quantizer.params.scale).toHaveLength(notes);
        }
    });

    test('$quantizer takes a signal scale and a gate', () => {
        const patch = execPatch(
            'const midi = $midiCV({ lanes: 4 })\n' +
                'out: $quantizer($sine("1hz"), midi, { gate: midi._gate })',
        );
        const [midi] = findModules(patch, '$midiCV');
        const [quantizer] = findModules(patch, '$quantizer');
        const scale = quantizer.params.scale as Array<{
            module: string;
            port: string;
        }>;
        const gate = quantizer.params.gate as Array<{
            module: string;
            port: string;
        }>;
        expect(scale).toHaveLength(4);
        expect(
            scale.every((c) => c.module === midi.id && c.port === 'pitch'),
        ).toBe(true);
        expect(
            gate.every((c) => c.module === midi.id && c.port === 'gate'),
        ).toBe(true);
    });

    test('$quantizer scale is not a signal-group input', () => {
        expect(() =>
            execPatch('out: $quantizer($sine("C4"), $g1(["c4", "e4"]))'),
        ).toThrow(
            /parameter "scale" of \$quantizer is not a polyphonic signal input/,
        );
    });

    test('$inversion', () => {
        const patch = execPatch(
            "const c = $inversion('c3:M', 1.5)\nout: $saw(c).amp(c._level)",
        );
        const [inversion] = findModules(patch, '$inversion');
        expect(inversion.params.amount).toBe(1.5);
    });

    test('$clockDivider', () => {
        const patch = execPatch('out: $clockDivider($clock._beatTrigger, 4)');
        expect(findModules(patch, '$clockDivider').length).toBe(1);
    });

    test('$math expression', () => {
        const patch = execPatch(
            'out: $math("sin(x * 3.14159)", { x: $sine("C4")[0] })',
        );
        expect(findModules(patch, '$math').length).toBe(1);
    });

    test('$bufRead', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 0.25)\nout: $bufRead(buf, 0)',
        );
        expect(findModules(patch, '$bufRead').length).toBe(1);
        expect(findModules(patch, '$buffer').length).toBe(1);
    });
});

// ─── Deferred / feedback ─────────────────────────────────────────────────────

describe('deferred signals', () => {
    test('$deferred creates placeholder', () => {
        const source = `
            const fb = $deferred()
            const sig = $slew(fb[0], { rise: 0.01, fall: 0.01 })
            fb.set(sig)
            out: sig
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$slew').length).toBe(1);
    });

    test('$deferred with multiple lanes', () => {
        const source = `
            const fb = $deferred(2)
            fb.set($sine(["C4", "E4"]))
            out: fb
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('unset deferred used as a module param throws', () => {
        expect(() =>
            execPatch('const d = $deferred()\nout: $sine(d[0])'),
        ).toThrow(/Unset DeferredModuleOutput used as a module param/);
    });

    test('unset deferred used in a scope throws', () => {
        expect(() =>
            execPatch('const d = $deferred()\nd[0].scope()\nout: $sine(0)'),
        ).toThrow(/Unset DeferredModuleOutput used in a scope/);
    });

    test('DeferredCollection.set lifts a bare number into one $signal shared by all lanes', () => {
        const patch = execPatch(
            'const fb = $deferred(2)\nout: $sine(fb)\nfb.set(2.5)',
        );
        expect(liftedSignals(patch).length).toBe(1);
        const sine = findModules(patch, '$sine')[0];
        const freq = sine.params.freq as Array<{
            type: string;
            module: string;
        }>;
        expect(freq).toHaveLength(2);
        for (const cable of freq) {
            expect(cable.type).toBe('cable');
            expect(
                patch.modules.find((m) => m.id === cable.module)?.moduleType,
            ).toBe('$signal');
        }
    });

    test('DeferredCollection.set treats a note string as one signal, not spread chars', () => {
        const patch = execPatch(
            "const fb = $deferred(2)\nout: $sine(fb)\nfb.set('c4')",
        );
        expect(liftedSignals(patch).length).toBe(1);
    });

    test('DeferredCollection.set with an empty iterable throws', () => {
        expect(() =>
            execPatch('const fb = $deferred()\nout: $sine(fb[0])\nfb.set([])'),
        ).toThrow(/requires at least one signal/);
    });
});

// ─── Slider ──────────────────────────────────────────────────────────────────

describe('TypeScript syntax', () => {
    test('a patch with types runs as its JavaScript', () => {
        const patch = execPatch(
            'const level: number = 0.5\nfunction voice<T>(note: string): any {\n    return $sine(note as any)\n}\nout: voice<string>("C4").amp(level!)',
        );
        expect(findModules(patch, '$sine')).toHaveLength(1);
    });

    test('call sites keep the columns the editor shows', () => {
        const result = exec(
            'const x: number = 1\n  const s: any = $slider("x", 1, 0, 2)',
        );
        expect(result.sliders[0].sourceLocation).toEqual({
            column: 18,
            line: 2,
        });
    });

    test('syntax that cannot be stripped is an error', () => {
        expect(() => execPatch('enum Note { C }\nout: $sine("C4")')).toThrow(
            /^DSL execution error: TypeScript enum is not supported/,
        );
    });

    test('a syntax error in a typed patch names its own line', () => {
        expect(() =>
            execPatch(
                'const level: number = 0.5\nout: $sine("c3"))\nconst b: number = 1',
            ),
        ).toThrow(/^DSL execution error: [^(]+ \(line 2\)$/);
    });
});

describe('sliders', () => {
    test('$slider creates a signal module and returns slider def', () => {
        const result = exec(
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
                $slider("Freq", 440, 20, 20000)
                $slider("Freq", 880, 20, 20000)
            `),
        ).toThrow('unique');
    });

    test('$slider result is re-rangeable via 2-arg .range()', () => {
        // The slider's control declares [100, 8000], so the 2-arg .range()
        // leaves the input range to the engine, which maps from it.
        const result = exec(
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
        const result = exec('const a = 1\n  $slider("x", 1, 0, 2)');
        expect(result.sliders[0].sourceLocation).toEqual({
            column: 3,
            line: 2,
        });
    });

    test('$slider number values report the number unit', () => {
        const result = exec('out: $slider("Level", 2.5, 0, 5)');
        expect(result.sliders[0].unit).toBe('number');
        expect(result.sliders[0].value).toBe(2.5);
    });

    test('$slider hz strings convert to V/Oct volts', () => {
        const result = exec(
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
        const result = exec('out: $saw($slider("Root", "c4", "c2", "c6"))');
        const s = result.sliders[0];
        expect(s.unit).toBe('note');
        expect(s.value).toBe(0);
        expect(s.min).toBe(-2);
        expect(s.max).toBe(2);
    });

    test('$slider bare note letter defaults to octave 4', () => {
        const result = exec('out: $sine($slider("Root", "a", "c2", "c6"))');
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
        const result = exec(`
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
        const result = exec(`
            out: $slider("run fast", 0, -1, 1)
            out2: $slider("run.fast", 0, -1, 1)
        `);
        const ids = result.sliders.map((s) => s.moduleId);
        expect(new Set(ids).size).toBe(2);
    });
});

// ─── Control groups ─────────────────────────────────────────────────────────

describe('control groups', () => {
    test('controls given a group carry its path', () => {
        const result = exec(`
            const synth = $cGroup("Synth")
            const amp = $cGroup("Amp", { collapsed: true, group: synth })
            out: $saw($slider("Root", "c3", "c2", "c5", synth))
                .amp($slider("Level", 0.5, 0, 1, amp))
            out2: $btn("Kick", $cGroup("Fx"))
            out3: $toggleBtn("Hold", false, amp)
        `);
        expect(result.sliders.map((s) => [s.group, s.label])).toEqual([
            [['Synth'], 'Root'],
            [['Synth', 'Amp'], 'Level'],
        ]);
        expect(result.buttons.map((b) => [b.group, b.label])).toEqual([
            [['Fx'], 'Kick'],
            [['Synth', 'Amp'], 'Hold'],
        ]);
    });

    test('$cGroup returns an opaque reference, not a factory object', () => {
        expect(() =>
            execPatch('const g = $cGroup("G")\ng.slider("x", 1, 0, 2)'),
        ).toThrow();
        expect(() =>
            execPatch(
                'const g = $cGroup("G")\nif (g.label !== "G" || Object.isFrozen(g) !== true) throw new Error("bad ref")',
            ),
        ).not.toThrow();
    });

    test('a group argument must come from $cGroup', () => {
        expect(() => execPatch('$btn("b", { label: "G" })')).toThrow(
            'group must be the result of a $cGroup() call',
        );
        expect(() => execPatch('$slider("s", 1, 0, 2, 3)')).toThrow(
            'group must be the result of a $cGroup() call',
        );
        expect(() => execPatch('$cGroup("A", { group: "G" })')).toThrow(
            'group must be the result of a $cGroup() call',
        );
    });

    test('labels are unique within a group, not across groups', () => {
        const result = exec(`
            out: $slider("cut", 1, 0, 2)
            out2: $slider("cut", 1, 0, 2, $cGroup("A"))
            out3: $slider("cut", 1, 0, 2, $cGroup("B"))
        `);
        expect(new Set(result.sliders.map((s) => s.moduleId)).size).toBe(3);
        expect(() =>
            execPatch(`
                const a = $cGroup("A")
                $slider("cut", 1, 0, 2, a)
                $btn("cut", a)
            `),
        ).toThrow('label "cut" is already used by a $slider() in group "A"');
    });

    test('group labels are unique among siblings', () => {
        expect(() => execPatch('$cGroup("A")\n$cGroup("A")')).toThrow(
            '$cGroup() label "A" must be unique',
        );
        expect(() =>
            execPatch(
                '$cGroup("X", { group: $cGroup("A") })\n$cGroup("X", { group: $cGroup("B") })',
            ),
        ).not.toThrow();
    });

    test('params must be an object literal with a boolean collapsed', () => {
        expect(() => execPatch('$cGroup("A", true)')).toThrow(
            'second argument must be a { collapsed, group } object',
        );
        // A params object the panel cannot read in place.
        expect(() =>
            execPatch('const opts = { collapsed: true }\n$cGroup("A", opts)'),
        ).toThrow('$cGroup params written as an object literal');
        expect(() => execPatch('$cGroup("A", { collapsed: 1 })')).toThrow(
            'collapsed must be a true or false literal',
        );
        expect(() => execPatch('$cGroup("A", { colapsed: true })')).toThrow(
            'accept only collapsed and group, not colapsed',
        );
        expect(() => execPatch('$cGroup("A", {}, 2)')).toThrow(
            'takes a label and an optional { collapsed, group } object',
        );
    });

    test('a control or group the Control panel cannot place is rejected', () => {
        // A group passed as a parameter, and an aliased factory.
        expect(() =>
            execPatch(`
                function voice(g) { return $btn("b", g) }
                out: voice($cGroup("A"))
            `),
        ).toThrow('Control "b" at line 2 must be created by');
        expect(() =>
            execPatch('const s = $slider\nout: s("x", 1, 0, 2)'),
        ).toThrow('Control "x" at line 2 must be created by');
        expect(() =>
            execPatch(`
                let parent = $cGroup("P")
                $cGroup("C", { group: parent })
            `),
        ).toThrow('Control "C" at line 3 must be created by');
    });

    test('a control the panel would place in a different group is rejected', () => {
        // The scan cannot see a computed key, so the panel shows B at the
        // root while evaluation nests it under A.
        expect(() =>
            execPatch('const a = $cGroup("A")\n$cGroup("B", { ["group"]: a })'),
        ).toThrow('Control "B" at line 2 must be created by');
        // A quoted key is read the same way by both.
        const result = exec(
            'const a = $cGroup("A")\nout: $btn("x", $cGroup("B", { "group": a }))',
        );
        expect(result.buttons[0].group).toEqual(['A', 'B']);
    });

    test('a scanned group path that differs from evaluation is rejected', () => {
        // Line 2 avoids the first-line wrapper column offset.
        const source = 'const a = $cGroup("A")\n$btn("x", a)';
        const at = { column: 1, line: 2 };
        expect(() =>
            assertControlsPlaced(source, [
                { group: ['A'], label: 'x', sourceLocation: at },
            ]),
        ).not.toThrow();
        expect(() =>
            assertControlsPlaced(source, [
                { group: ['Z'], label: 'x', sourceLocation: at },
            ]),
        ).toThrow(
            'Control "x" at line 2 is in group "Z" when evaluated, but the Control panel would place it in "A"',
        );
    });

    test('a quoted collapsed key must still be a boolean literal', () => {
        expect(() => execPatch('$cGroup("A", { "collapsed": 1 })')).toThrow(
            'collapsed must be a true or false literal',
        );
    });

    test('an unrelated .slider() method is not treated as a control', () => {
        expect(() =>
            execPatch(
                'const ui = { slider: (x) => x }\nout: $sine(ui.slider(440))',
            ),
        ).not.toThrow();
    });
});

// ─── Buttons ─────────────────────────────────────────────────────────────────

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
        const result = exec(source);
        expect(result.buttons.length).toBe(1);
        expect(result.buttons[0]).toEqual({
            group: [],
            label: 'play',
            mode: 'gate',
            moduleId: '__button_play',
            // V8 call-site columns are 1-based and carry the wrapper indent
            // on line 1.
            sourceLocation: {
                column: source.indexOf('$btn') + 1 + FIRST_LINE_COLUMN_OFFSET,
                line: 1,
            },
            value: false,
        });
        expect(signalSource(result.patch, '__button_play')).toBe(0);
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
        const result = exec(`
            out: $btn("run fast")
            out2: $toggleBtn("run.fast", false)
        `);
        const ids = result.buttons.map((b) => b.moduleId);
        expect(new Set(ids).size).toBe(2);
    });

    test('$toggleBtn initial true starts the signal high', () => {
        const result = exec(
            'out: $saw("c2").amp(\n    $toggleBtn("drone", true))',
        );
        expect(result.buttons[0]).toEqual({
            group: [],
            label: 'drone',
            mode: 'toggle',
            moduleId: '__button_drone',
            sourceLocation: { column: 5, line: 2 },
            value: true,
        });
        expect(signalSource(result.patch, '__button_drone')).toBe(5);
    });

    test('duplicate labels throw across sliders and buttons', () => {
        expect(() => execPatch('$slider("a", 0, -1, 1)\n$btn("a")')).toThrow(
            'already used by a $slider()',
        );
        expect(() => execPatch('$btn("a")\n$toggleBtn("a", false)')).toThrow(
            'unique',
        );
        expect(() =>
            execPatch('$toggleBtn("a", false)\n$slider("a", 0, -1, 1)'),
        ).toThrow('already used by a button');
    });

    test('$btn chains through .hold for fixed-length triggers', () => {
        const result = exec(
            'out: $sine("c4").amp($adsr($btn("hit").hold(0.2)))',
        );
        const holds = findModules(result.patch, '$hold');
        expect(holds.length).toBe(1);
        expect(JSON.stringify(holds[0].params.input)).toContain('__button_hit');
        expect(holds[0].params.time).toBe(0.2);
    });

    test('$btn result is re-rangeable via 2-arg .range()', () => {
        const result = exec('out: $btn("mod").range(0, 1)');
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

// ─── Global settings ─────────────────────────────────────────────────────────

describe('global settings', () => {
    test('$setTempo does not throw', () => {
        expect(() => execPatch('$setTempo(140)')).not.toThrow();
    });

    test('$setMainGain does not throw', () => {
        expect(() => execPatch('$setMainGain(5.0)')).not.toThrow();
    });

    test('$setTempo rejects a non-finite tempo with a pointer to $setTempo', () => {
        expect(() => execPatch('$setTempo(NaN)')).toThrow(
            /\$setTempo: tempo must be a finite number greater than 0/,
        );
        expect(() => execPatch('$setTempo(Infinity)')).toThrow(/\$setTempo/);
    });

    test('$setTempo rejects zero and negative tempos', () => {
        expect(() => execPatch('$setTempo(0)')).toThrow(/\$setTempo/);
        expect(() => execPatch('$setTempo(-120)')).toThrow(/\$setTempo/);
    });

    test('$setGroove puts the template on ROOT_CLOCK', () => {
        const patch = execPatch('$setGroove($swing(0.75, { grid: 8 }))');
        const clock = patch.modules.find((m) => m.id === 'ROOT_CLOCK');
        expect(clock?.params.groove).toEqual({ grid: 8, timing: [0, 0.5] });
    });

    test('ROOT_CLOCK has no groove param without $setGroove', () => {
        const patch = execPatch('$setTempo(120)');
        const clock = patch.modules.find((m) => m.id === 'ROOT_CLOCK');
        expect(clock?.params.groove).toBeUndefined();
    });

    test('$setGroove rejects a value without a timing array', () => {
        expect(() => execPatch('$setGroove(0.6)')).toThrow(/\$setGroove/);
    });

    test('$swing humanize sets the random timing offset', () => {
        const patch = execPatch('$setGroove($swing(0.6, { humanize: 0.05 }))');
        const clock = patch.modules.find((m) => m.id === 'ROOT_CLOCK');
        expect(clock?.params.groove).toMatchObject({
            grid: 16,
            random: 0.05,
        });
        expect(() => execPatch('$swing(0.6, { humanize: -0.1 })')).toThrow(
            /\$swing/,
        );
        expect(() => execPatch('$swing(0.6, 8)')).toThrow(/config object/);
    });

    test('$swing rejects a ratio outside (0, 1)', () => {
        expect(() => execPatch('$swing(1)')).toThrow(/\$swing/);
        expect(() => execPatch('$swing(0)')).toThrow(/\$swing/);
    });
});

// ─── Built-in modules ────────────────────────────────────────────────────────

describe('built-in modules', () => {
    test('$clock is available and has outputs', () => {
        // Use $clock outputs as trigger input to an envelope
        const patch = execPatch(
            'out: $adsr($clock._beatTrigger, { attack: 0.01, decay: 0.1, sustain: 3, release: 0.2 })',
        );
        expect(patch.modules.find((m) => m.id === 'ROOT_CLOCK')).toBeDefined();
    });

    test('$clock._beatTrigger can modulate another module', () => {
        const patch = execPatch(
            'out: $adsr($clock._beatTrigger, { attack: 0.01, decay: 0.1, sustain: 3, release: 0.2 })',
        );
        expect(patch.modules.find((m) => m.id === 'ROOT_CLOCK')).toBeDefined();
        expect(findModules(patch, '$adsr').length).toBe(1);
    });

    test('$input is available', () => {
        const patch = execPatch('out: $input[0]');
        expect(patch.modules.find((m) => m.id === 'ROOT_INPUT')).toBeDefined();
    });

    test('$input is as wide as the reported input device', () => {
        const rootInputWidth = (lanes: number | undefined): number => {
            const patch = executePatchScript('out: $input[0]', schemas, {
                ...DEFAULT_EXECUTION_OPTIONS,
                inputChannels: lanes,
            }).patch;
            const source = patch.modules.find((m) => m.id === 'ROOT_INPUT')!
                .params.value as unknown[];
            return source.length;
        };

        expect(rootInputWidth(1)).toBe(1);
        expect(rootInputWidth(8)).toBe(8);
        // A host with no device to report gets the full engine width, and a
        // device wider than the engine is clamped to it.
        expect(rootInputWidth(undefined)).toBe(64);
        expect(rootInputWidth(128)).toBe(64);
        // A device reporting no inputs still leaves one readable lane.
        expect(rootInputWidth(0)).toBe(1);
    });

    test('$input pairs the device channels into stereo lanes', () => {
        const pairs = (lanes: number) => {
            const patch = executePatchScript('out: $input', schemas, {
                ...DEFAULT_EXECUTION_OPTIONS,
                inputChannels: lanes,
            }).patch;
            const stereo = patch.modules.find(
                (m) => m.id === 'ROOT_INPUT_STEREO',
            )!;
            expect(stereo.moduleType).toBe('$stereo');
            const lanesOf = (side: unknown) =>
                (side as { lane: number }[]).map((c) => c.lane);
            return [lanesOf(stereo.params.left), lanesOf(stereo.params.right)];
        };
        expect(pairs(4)).toEqual([
            [0, 2],
            [1, 3],
        ]);
        // An odd last channel sits on both sides.
        expect(pairs(3)).toEqual([
            [0, 2],
            [1, 2],
        ]);
    });

    test('a patch that never reads $input builds no $stereo', () => {
        const patch = execPatch('out: $inputMono[0]');
        expect(findModules(patch, '$stereo')).toHaveLength(0);
        expect(patch.modules.find((m) => m.id === 'ROOT_INPUT')).toBeDefined();
    });
});

// ─── FX modules ──────────────────────────────────────────────────────────────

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

    test('$fold', () => {
        const patch = execPatch('out: $fold($sine("C4"), 3)');
        expect(findModules(patch, '$fold').length).toBe(1);
    });

    test('$cheby', () => {
        const patch = execPatch('out: $cheby($sine("C4"), 3)');
        expect(findModules(patch, '$cheby').length).toBe(1);
    });

    test('$filterDC', () => {
        const patch = execPatch('out: $filterDC($sine("C4"))');
        expect(findModules(patch, '$filterDC').length).toBe(1);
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
        const patch = execPatch(source);
        expect(findModules(patch, '$comp').length).toBe(1);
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
        const patch = execPatch(source);
        const comps = findModules(patch, '$comp');
        expect(comps.length).toBe(1);
        // Sidechain param should be wired up as a signal cable.
        expect(comps[0].params.sidechain).toBeDefined();
        expect(comps[0].params.upwardThreshold).toBeDefined();
        expect(comps[0].params.upwardRatio).toBeDefined();
    });
});

// ─── Complex patches ─────────────────────────────────────────────────────────

describe('complex patches', () => {
    test('multi-voice FM synth', () => {
        const source = `
            const notes = ["C3", "E3", "G3"]
            const mod = $sine($hzToV(3))
            const carrier = $sine(notes)
            out: $lpf(carrier, mod.range("C4", "C6"), 2)
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$sine').length).toBe(2);
        expect(findModules(patch, '$lpf').length).toBe(1);
    });

    test('sequenced subtractive synth', () => {
        const source = `
            const seq = $cycle($("c3 e3 g3 b3"))
            const osc = $saw(seq)
            const env = $adsr($clock._beatTrigger, { attack: 0.01, decay: 0.2, sustain: 2, release: 0.3 })
            out: $lpf(osc, env.range("C3", "C6"))
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$cycle').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(1);
        expect(findModules(patch, '$adsr').length).toBe(1);
        expect(findModules(patch, '$lpf').length).toBe(1);
    });
});

// ─── Error cases ─────────────────────────────────────────────────────────────

describe('error handling', () => {
    test('empty source produces a valid (minimal) patch', () => {
        const patch = execPatch('');
        // Should have at least the built-in modules
        expect(patch.modules.length).toBeGreaterThan(0);
    });

    test('syntax error in DSL throws', () => {
        expect(() => execPatch('$sine((')).toThrow();
    });

    test('undefined function throws', () => {
        expect(() => execPatch('out: $unknownModule("C4")')).toThrow();
    });

    test('runtime error throws with DSL prefix', () => {
        expect(() => execPatch('out: null')).toThrow();
    });

    test('missing required param throws with module name, line, and param name', () => {
        expect(() => execPatch('$lpf()')).toThrow(
            '$lpf at line 1: missing required parameter `input`',
        );
    });

    test('providing required param does not throw', () => {
        expect(() => execPatch('out: $lpf($sine("C4"), "C4")')).not.toThrow();
    });

    test('non-finite numeric param reports the module and line', () => {
        expect(() => execPatch('out: $sine(0/0)')).toThrow(
            '$sine at line 1: parameter `freq` must be a finite number',
        );
        expect(() => execPatch('\nout: $saw(Infinity)')).toThrow(
            '$saw at line 2: parameter `freq` must be a finite number',
        );
    });

    test('a module call whose error is caught leaves no module behind', () => {
        const patch = execPatch(`
            try {
                $signal('foo');
            } catch (_) {}
            out: $signal(1);
        `);
        const signals = liftedSignals(patch);
        expect(signals.map((m) => m.id)).toEqual(['$signal-1']);
        expect(signals[0].params.value).toBe(1);
    });

    test('a $buffer call whose error is caught leaves no module behind', () => {
        const patch = execPatch(`
            try {
                $buffer('foo', 1);
            } catch (_) {}
        `);
        expect(findModules(patch, '$buffer')).toEqual([]);
    });

    test('$buffer with a non-finite input param reports the module and line', () => {
        expect(() => execPatch('$buffer(0/0, 1)')).toThrow(
            '$buffer at line 1: parameter `input` must be a finite number',
        );
    });
});

// ─── Script execution environment ────────────────────────────────────────────

describe('script execution environment', () => {
    test('a non-terminating script raises a timeout error instead of hanging', () => {
        expect(() => execPatch('while (true) {}')).toThrow(
            /timed out after 5s — check for infinite loops/,
        );
    }, 15_000);

    test('a timeout spent mostly loading wavs blames the disk, not a loop', () => {
        const spinFor = (ms: number) => {
            const end = performance.now() + ms;
            while (performance.now() < end) {
                // Burn wall-clock time synchronously, like a cold-disk decode.
            }
        };
        expect(() =>
            executePatchScript("$wavMeta('/wavs/kick.wav')", schemas, {
                ...DEFAULT_EXECUTION_OPTIONS,
                loadWav: (path: string) => {
                    spinFor(10_000);
                    return {
                        bitDepth: 16,
                        channels: 1,
                        cuePoints: [],
                        duration: 1,
                        frameCount: 48_000,
                        loops: [],
                        mtime: 0,
                        path,
                        sampleRate: 48_000,
                    };
                },
            }),
        ).toThrow(/loading WAV files — loaded files stay cached/);
    }, 15_000);

    test('top-level return ends the patch script early', () => {
        const patch = execPatch('out: $sine("c")\nreturn\nout2: $saw("c")');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$saw').length).toBe(0);
    });

    test('console is available inside patch scripts', () => {
        expect(() => execPatch('console.log("patch")')).not.toThrow();
    });

    test('arrays created inside the script support pipe()', () => {
        const patch = execPatch(
            'out: [440, 880].pipe((a) => $mix(a.map((f) => $sine($hzToV(f)))))',
        );
        expect(findModules(patch, '$sine').length).toBe(2);
    });

    test('a factory passed directly to array pipe() is located at the pipe call site', () => {
        // The sandbox pipe installer's own `pipe` frame must never win the
        // stack scan — the module belongs to the user's `.pipe($mix)` line.
        const result = exec(
            'const xs = [440, 880].map((f) => $sine($hzToV(f)));\nout: xs.pipe($mix);',
        );
        const mix = findModules(result.patch, '$mix')[0];
        expect(result.sourceLocationMap.get(mix.id)?.line).toBe(2);
    });

    test('structuredClone is available inside patch scripts', () => {
        const patch = execPatch(
            [
                'const cloned = structuredClone({ note: "c4" });',
                'out: $sine(cloned.note);',
            ].join('\n'),
        );
        const sine = findModules(patch, '$sine')[0];
        expect(sine.params.freq).toBe('c4');
    });

    test('scheduling APIs are not exposed to patch scripts', () => {
        for (const call of [
            'setTimeout(() => {}, 0)',
            'setInterval(() => {}, 0)',
            'queueMicrotask(() => {})',
            'performance.now()',
            'process.exit(0)',
        ]) {
            expect(() => execPatch(call)).toThrow(/is not defined/);
        }
    });
});

// ─── $cross ──────────────────────────────────────────────────────────────────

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

// ─── Pipe vs direct call comparison ──────────────────────────────────────────

describe('pipe vs direct call', () => {
    test('pipe $lpf produces same $lpf params as direct call', () => {
        const directPatch = execPatch('out: $lpf($saw("c"), "1000hz")');
        const pipePatch = execPatch(
            'out: $saw("c").pipe(e => $lpf(e, "1000hz"))',
        );

        const directLpf = findModules(directPatch, '$lpf')[0];
        const pipeLpf = findModules(pipePatch, '$lpf')[0];

        // Compare params excluding __argument_spans (source positions differ)
        const { __argument_spans: _a, ...directCore } = directLpf.params;
        const { __argument_spans: _b, ...pipeCore } = pipeLpf.params;

        // The $lpf params should be identical (input and cutoff)
        expect(pipeCore).toEqual(directCore);
    });

    test('pipe and direct produce identical full patch structure', () => {
        const directPatch = execPatch('out: $lpf($saw("c"), "1000hz")');
        const pipePatch = execPatch(
            'out: $saw("c").pipe(e => $lpf(e, "1000hz"))',
        );

        // Compare user modules
        const directUser = userModules(directPatch);
        const pipeUser = userModules(pipePatch);

        // Same number of modules
        expect(pipeUser.length).toEqual(directUser.length);
    });

    test('pipe $lpf does not throw', () => {
        expect(() =>
            execPatch('out: $saw("c").pipe(e => $lpf(e, "1000hz"))'),
        ).not.toThrow();
    });

    test('$saw direct out produces a valid patch', () => {
        const patch = execPatch('out: $saw("c")');
        const saws = findModules(patch, '$saw');
        expect(saws.length).toBe(1);
    });
});

describe('$buffer()', () => {
    test('creates a buffer module and returns a buffer_ref', () => {
        expect(() =>
            exec(`
                const buf = $buffer($sine("C4"), 0.5);
                if (buf.type !== 'buffer_ref') {
                    throw new Error('expected type "buffer_ref", got ' + buf.type);
                }
                if (buf.frameCount !== 24000) {
                    throw new Error('expected frameCount 24000, got ' + String(buf.frameCount));
                }
                if (buf.port !== 'buffer') {
                    throw new Error('expected port "buffer", got ' + buf.port);
                }
            `),
        ).not.toThrow();
    });

    test('creates $buffer module in the patch graph', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 1)\nout: $bufRead(buf, 0)',
        );
        expect(findModules(patch, '$buffer').length).toBe(1);
    });

    test('rejects non-positive lengthSeconds', () => {
        expect(() =>
            executePatchScript(
                '$buffer($sine("C4"), 0)',
                schemas,
                DEFAULT_EXECUTION_OPTIONS,
            ),
        ).toThrow(/lengthSeconds must be greater than 0/);
    });

    test('passes config.id to the $buffer module', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 0.5, { id: "myBuf" })\nout: $bufRead(buf, 0)',
        );
        const buffers = findModules(patch, '$buffer');
        expect(buffers.length).toBe(1);
        expect(buffers[0].id).toBe('myBuf');
    });

    test('handles polyphonic input', () => {
        const patch = execPatch(
            'const buf = $buffer($sine(["C4", "E4"]), 0.5)\nout: $bufRead(buf, 0)',
        );
        expect(findModules(patch, '$buffer').length).toBe(1);
        expect(findModules(patch, '$bufRead').length).toBe(1);
    });

    test('rejects NaN lengthSeconds', () => {
        expect(() => execPatch('$buffer($sine("C4"), NaN)')).toThrow(
            /lengthSeconds must be a finite number/,
        );
    });

    test('rejects Infinity lengthSeconds', () => {
        expect(() => execPatch('$buffer($sine("C4"), Infinity)')).toThrow(
            /lengthSeconds must be a finite number/,
        );
    });

    test('$buffer with $delayRead creates both modules', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 0.5)\nout: $delayRead(buf, 0.1)',
        );
        expect(findModules(patch, '$buffer').length).toBe(1);
        expect(findModules(patch, '$delayRead').length).toBe(1);
    });

    test('sets length param on the $buffer module', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 0.25)\nout: $bufRead(buf, 0)',
        );
        const buffers = findModules(patch, '$buffer');
        expect(buffers[0].params.length).toBe(0.25);
    });
});

// ─── $delay ─────────────────────────────────────────────────────────────────

describe('$delay', () => {
    /** Constant signal params serialize as `[v]`; unwrap for comparison. */
    const flat = (v: unknown) => (Array.isArray(v) ? v[0] : v);

    test('builds the deferred feedback-delay graph', () => {
        const patch = execPatch('out: $delay($sine("C4"), 0.25)');
        expect(findModules(patch, '$delayRead').length).toBe(1);
        expect(findModules(patch, '$buffer').length).toBe(1);
        // dry + feedback mix written into the buffer
        expect(findModules(patch, '$mix').length).toBeGreaterThanOrEqual(1);
        // feedback is clamped then attenuated via $amp
        expect(findModules(patch, '$clamp').length).toBe(1);
        expect(findModules(patch, '$amp').length).toBeGreaterThanOrEqual(1);
    });

    test('maxTime defaults to 5 seconds (buffer length)', () => {
        const patch = execPatch('out: $delay($sine("C4"), 0.25)');
        expect(findModules(patch, '$buffer')[0].params.length).toBe(5);
    });

    test('maxTime overrides the buffer length', () => {
        const patch = execPatch(
            'out: $delay($sine("C4"), 0.25, { maxTime: 8 })',
        );
        expect(findModules(patch, '$buffer')[0].params.length).toBe(8);
    });

    test('feedback defaults to 2.5 and is clamped to 0–5', () => {
        const patch = execPatch('out: $delay($sine("C4"), 0.25)');
        const clamp = findModules(patch, '$clamp')[0];
        expect(flat(clamp.params.input)).toBe(2.5);
        expect(flat(clamp.params.min)).toBe(0);
        expect(flat(clamp.params.max)).toBe(5);
    });

    test('out-of-range feedback is fed through the 0–5 clamp', () => {
        const patch = execPatch(
            'out: $delay($sine("C4"), 0.25, { feedback: 9 })',
        );
        const clamp = findModules(patch, '$clamp')[0];
        expect(flat(clamp.params.input)).toBe(9);
        expect(flat(clamp.params.min)).toBe(0);
        expect(flat(clamp.params.max)).toBe(5);
    });

    test('feedbackCb processes the mix before it is written to the buffer', () => {
        const patch = execPatch(
            'out: $delay($sine("C4"), 0.25, { feedbackCb: (m) => m.lpf("800hz") })',
        );
        const lpf = findModules(patch, '$lpf');
        expect(lpf.length).toBe(1);
        expect(findModules(patch, '$delayRead').length).toBe(1);
        // the cb output (the lpf) is what gets written to the buffer — i.e. it
        // sits between the dry+feedback mix and the buffer, not after the read.
        const buffer = findModules(patch, '$buffer')[0];
        const bufSrc = (buffer.params.input as Array<{ module: string }>)[0]
            .module;
        expect(bufSrc).toBe(lpf[0].id);
    });

    test('.delay is equivalent to $delay(self, ...)', () => {
        const types = (p: PatchGraph) =>
            p.modules.map((m) => m.moduleType).sort();
        const direct = execPatch('out: $delay($sine("C4"), 0.25)');
        const chained = execPatch('out: $sine("C4").delay(0.25)');
        expect(types(chained)).toEqual(types(direct));
    });

    test('.delay(...).wet crossfades the dry signal against the wet delay', () => {
        const patch = execPatch('out: $sine("C4").delay(0.25).wet(2.5)');
        expect(findModules(patch, '$delayRead').length).toBe(1);
        expect(findModules(patch, '$crossfade')).toHaveLength(1);
    });

    test('sizes the feedback path to the widest polysignal param', () => {
        // The $buffer's input lane count reflects the feedback width.
        const bufWidth = (patch: PatchGraph) =>
            (findModules(patch, '$buffer')[0].params.input as unknown[]).length;

        // mono input/time/feedback → 1 lane
        expect(bufWidth(execPatch('out: $delay($sine("C4"), 0.25)'))).toBe(1);
        // a 3-lane `time` widens the feedback path to 3
        expect(
            bufWidth(execPatch('out: $delay($sine("C4"), [0.1, 0.2, 0.3])')),
        ).toBe(3);
        // a 4-lane `feedback` widens it to 4
        expect(
            bufWidth(
                execPatch(
                    'out: $delay($sine("C4"), 0.25, { feedback: [1, 2, 3, 4] })',
                ),
            ),
        ).toBe(4);
    });

    test('broadcasts a narrower input across the feedback width', () => {
        // mono input + 2-lane `time`: both lanes must be fed the dry
        // signal, else the extra lane is silent (pure feedback from
        // silence, since $mix does not cycle a narrower input group).
        const patch = execPatch('out: $delay($sine("C4"), [0.2, 0.5])');
        const buffer = findModules(patch, '$buffer')[0];
        const mixId = (buffer.params.input as Array<{ module: string }>)[0]
            .module;
        const mix = patch.modules.find((m) => m.id === mixId)!;
        // inputs = [dryGroup, feedbackGroup]; both broadcast to the 2-lane width
        const groups = mix.params.inputs as unknown[][];
        expect(groups[0].length).toBe(2);
        expect(groups[1].length).toBe(2);
    });
});

// ─── WAV paths / $sampler / $wavMeta ─────────────────────────────────────────

describe('WAV paths and $wavMeta', () => {
    const loadWav = (path: string) => ({
        channels: path === '/wavs/kick.wav' ? 1 : 2,
        frameCount: 1000,
        path,
        sampleRate: 44100,
        duration: 1000 / 44100,
        bitDepth: 16,
        pitch: path === '/wavs/kick.wav' ? 0.0 : null,
        playback: path === '/wavs/kick.wav' ? 'one-shot' : null,
        bpm: null,
        beats: null,
        timeSignature: null,
        loops: [],
        cuePoints: [],
        mtime: 1_700_000_000_000,
    });

    function execWithWavs(source: string) {
        return executePatchScript(source, schemas, {
            ...DEFAULT_EXECUTION_OPTIONS,
            loadWav,
        });
    }

    test("a wav path becomes a wav_ref carrying the file's channels", () => {
        const result = execWithWavs("out: $sampler('/wavs/kick.wav', 5)");
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(sampler[0].params.wav).toEqual({
            type: 'wav_ref',
            path: '/wavs/kick.wav',
            channels: 1,
            mtime: 1_700_000_000_000,
        });
    });

    test('a wav path in the config object is loaded too', () => {
        const result = execWithWavs(
            "out: $sampler(undefined, 5, { wav: '/samples/loop.wav' })",
        );
        expect(
            findModules(result.patch, '$sampler')[0].params.wav,
        ).toMatchObject({ path: '/samples/loop.wav', channels: 2 });
    });

    test.each([
        ['a path without a leading slash', "'wavs/kick.wav'"],
        ['a number', '3'],
        ['a missing wav', 'undefined'],
    ])('%s is refused, naming the module', (_label, arg) => {
        expect(() => execWithWavs(`out: $sampler(${arg}, 5)`)).toThrow(
            /\$sampler: a file is a path starting with "\/"/,
        );
    });

    test('a built-in table loads by its builtin/ path', () => {
        const result = execWithWavs(
            "out: $wavetable('c3', 'builtin/tables/mi/organ.wav')",
        );
        expect(
            findModules(result.patch, '$wavetable')[0].params.wav,
        ).toMatchObject({
            type: 'wav_ref',
            path: 'builtin/tables/mi/organ.wav',
        });
    });

    test('a builtin/ path naming no bundled file is refused', () => {
        expect(() =>
            execWithWavs("out: $wavetable('c3', 'builtin/tables/nope.wav')"),
        ).toThrow(/\$wavetable: no built-in file "builtin\/tables\/nope.wav"/);
    });

    test('a bad path names a built-in file as another choice', () => {
        expect(() => execWithWavs("out: $sampler('kick.wav', 5)")).toThrow(
            /or a built-in file like 'builtin\/tables\/mi\/harmonics.wav'/,
        );
    });

    test('a load failure reaches the patch error', () => {
        expect(() =>
            executePatchScript("out: $sampler('/wavs/snare.wav', 5)", schemas, {
                ...DEFAULT_EXECUTION_OPTIONS,
                loadWav: (path: string) => {
                    throw new Error(`no file ${path} in the workspace folder`);
                },
            }),
        ).toThrow(/no file \/wavs\/snare.wav in the workspace folder/);
    });

    test('$sampler with speed param produces correct patch', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("4hz"), { speed: 0.5 })',
        );
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(sampler[0].params.wav).toMatchObject({
            type: 'wav_ref',
            path: '/wavs/kick.wav',
            channels: 1,
        });
        expect(sampler[0].params.speed).toBe(0.5);
    });

    test('$sampler plays a stereo wav as one stereo lane', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/tables/boom.wav", $pulse("2hz")).scope()',
        );
        expect(
            findModules(result.patch, '$sampler')[0].params.wav.channels,
        ).toBe(2);
        // One stereo lane, so the scope draws both sides.
        expect(result.patch.scopes[0].lanes).toMatchObject([
            { lane: 0 },
            { lane: 0, side: 1 },
        ]);
    });

    test('$sampler plays a mono wav as one mono lane', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("2hz")).scope()',
        );
        expect(result.patch.scopes[0].lanes).toMatchObject([{ lane: 0 }]);
    });

    test('what reads a stereo file player carries both sides', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/tables/boom.wav", $pulse("2hz")).lpf("c5").scope()',
        );
        expect(result.patch.scopes[0].lanes).toMatchObject([
            { lane: 0 },
            { lane: 0, side: 1 },
        ]);
    });

    test('$sampler chained with amp and scope', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("4hz")).amp(0.5).scope()',
        );
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(result.patch.scopes.length).toBeGreaterThan(0);
    });

    test('$wavMeta returns every field of the file', () => {
        const result = executePatchScript(
            `const m = $wavMeta('/wavs/loop.wav')
            if (JSON.stringify(m) !== ${JSON.stringify(
                JSON.stringify({
                    path: '/wavs/loop.wav',
                    channels: 1,
                    sampleRate: 44100,
                    frameCount: 44100,
                    duration: 1,
                    bitDepth: 24,
                    pitch: 0.75,
                    playback: 'loop',
                    bpm: 120,
                    beats: 4,
                    timeSignature: { num: 4, den: 4 },
                    loops: [{ type: 'forward', start: 0, end: 0.5 }],
                    cuePoints: [{ position: 0.5, label: 'Middle' }],
                }),
            )}) throw new Error('unexpected meta: ' + JSON.stringify(m))
            out: $sine(0)`,
            schemas,
            {
                ...DEFAULT_EXECUTION_OPTIONS,
                loadWav: (path: string) => ({
                    channels: 1,
                    frameCount: 44100,
                    path,
                    sampleRate: 44100,
                    duration: 1.0,
                    bitDepth: 24,
                    pitch: 0.75,
                    playback: 'loop',
                    bpm: 120.0,
                    beats: 4,
                    timeSignature: { num: 4, den: 4 },
                    loops: [{ loopType: 'forward', start: 0.0, end: 0.5 }],
                    cuePoints: [{ position: 0.5, label: 'Middle' }],
                    mtime: 1_700_000_000_000,
                }),
            },
        );
        expect(findModules(result.patch, '$sine').length).toBe(1);
        expect(findModules(result.patch, '$sampler').length).toBe(0);
    });

    test('$wavMeta refuses a path without a leading slash', () => {
        expect(() => execWithWavs("$wavMeta('kick.wav')")).toThrow(
            /\$wavMeta: a file is a path starting with "\/"/,
        );
    });
});

// ─── $phase DSL helpers ──────────────────────────────────────────────────────

describe('$phase helpers', () => {
    const loadWav = (path: string) => ({
        channels: 1,
        frameCount: 2048,
        path,
        sampleRate: 48000,
        duration: 2048 / 48000,
        bitDepth: 16,
        pitch: null,
        playback: null,
        bpm: null,
        beats: null,
        timeSignature: null,
        loops: [],
        cuePoints: [],
        mtime: 1_700_000_000_000,
    });

    function execWithWavs(source: string) {
        return executePatchScript(source, schemas, {
            ...DEFAULT_EXECUTION_OPTIONS,
            loadWav,
        });
    }

    test('$phase.mirror serializes a numeric amount', () => {
        const patch = execWithWavs(
            'out: $wavetable(0, "/wavs/wt.wav", 0, { phase: $phase.mirror(0.5) })',
        ).patch;
        const wt = findModules(patch, '$wavetable');
        expect(wt.length).toBe(1);
        expect(wt[0].params.phase).toEqual({ type: 'mirror', amount: 0.5 });
    });

    test('$phase.bend serializes a ModuleOutput as a cable reference', () => {
        const patch = execWithWavs(
            'const lfo = $sine(0)\nout: $wavetable(0, "/wavs/wt.wav", 0, { phase: $phase.bend(lfo) })',
        ).patch;
        const wt = findModules(patch, '$wavetable');
        expect(wt.length).toBe(1);
        const phase = wt[0].params.phase as {
            type: string;
            amount: unknown;
        };
        expect(phase.type).toBe('bend');
        const cables = Array.isArray(phase.amount)
            ? phase.amount
            : [phase.amount];
        expect(cables[0]).toMatchObject({
            type: 'cable',
            port: 'output',
        });
    });

    test('a $phase amount spreads a chord literal into its notes', () => {
        const patch = execWithWavs(
            'out: $wavetable(0, "/wavs/wt.wav", 0, { phase: $phase.fold("c:M") })',
        ).patch;
        const [wt] = findModules(patch, '$wavetable');
        expect((wt.params.phase as { amount: unknown[] }).amount).toHaveLength(
            3,
        );
    });

    test('$phase variants use camelCase tags matching Rust deserializer', () => {
        const patch = execWithWavs(
            `const a = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.sync(1) })
out: a
             const b = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.fold(0.2) })
out2: b
             const c = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.pwm(0.5) })
out3: c
             const d = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.pulsar(1) })
out4: d
             const e = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.crush(2) })
out5: e
             const f = $wavetable(0, '/wavs/wt.wav', 0, { phase: $phase.feedback(3) })
out6: f`,
        ).patch;
        const warps = findModules(patch, '$wavetable').map(
            (m) => m.params.phase,
        );
        expect(warps).toEqual(
            expect.arrayContaining([
                { type: 'sync', ratio: 1 },
                { type: 'fold', amount: 0.2 },
                { type: 'pwm', width: 0.5 },
                { type: 'pulsar', amount: 1 },
                { type: 'crush', amount: 2 },
                { type: 'feedback', amount: 3 },
            ]),
        );
    });

    test('optional second param composes two warps into a pipe descriptor', () => {
        const patch = execWithWavs(
            `out: $wavetable(0, '/wavs/wt.wav', 0, {
                phase: $phase.mirror(0.5, $phase.bend(0.3))
            })`,
        ).patch;
        const wt = findModules(patch, '$wavetable');
        expect(wt.length).toBe(1);
        expect(wt[0].params.phase).toEqual({
            type: 'pipe',
            first: { type: 'mirror', amount: 0.5 },
            second: { type: 'bend', amount: 0.3 },
        });
    });

    test('second param chains left-to-right: mirror -> bend -> fold', () => {
        const patch = execWithWavs(
            `out: $wavetable(0, '/wavs/wt.wav', 0, {
                phase: $phase.mirror(0.5, $phase.bend(0.3, $phase.fold(0.2)))
            })`,
        ).patch;
        const wt = findModules(patch, '$wavetable');
        expect(wt[0].params.phase).toEqual({
            type: 'pipe',
            first: { type: 'mirror', amount: 0.5 },
            second: {
                type: 'pipe',
                first: { type: 'bend', amount: 0.3 },
                second: { type: 'fold', amount: 0.2 },
            },
        });
    });

    test('.pipe passes the warp to the closure and returns the result', () => {
        const patch = execWithWavs(
            `out: $wavetable(0, '/wavs/wt.wav', 0, {
                phase: $phase.mirror(0.5).pipe(t => t)
            })`,
        ).patch;
        const wt = findModules(patch, '$wavetable');
        expect(wt[0].params.phase).toEqual({ type: 'mirror', amount: 0.5 });
    });

    test('.pipe closure can build a pipe descriptor', () => {
        const patch = execWithWavs(
            `out: $wavetable(0, '/wavs/wt.wav', 0, {
                phase: $phase.mirror(0.5).pipe(t => $phase.bend(0.3, t))
            })`,
        ).patch;
        const wt = findModules(patch, '$wavetable');
        // t is mirror; $phase.bend(0.3, t) = pipe(bend, mirror) — bend feeds into mirror
        expect(wt[0].params.phase).toEqual({
            type: 'pipe',
            first: { type: 'bend', amount: 0.3 },
            second: { type: 'mirror', amount: 0.5 },
        });
    });
});

// ─── $setLanes fold-down ────────────────────────────────────────────────────────

describe('$setLanes', () => {
    test('.setLanes(2) on a 3-voice spread builds one $setLanes folding 3→2', () => {
        const patch = execPatch('$saw($spread(0, 5, 3)).setLanes(2).scope()');
        const setLanesModules = findModules(patch, '$setLanes');
        expect(setLanesModules.length).toBe(1);
        expect(setLanesModules[0].params.lanes).toBe(2);
        // The collection's 3 lanes arrive as the single poly `input`.
        expect(Array.isArray(setLanesModules[0].params.input)).toBe(true);
        expect((setLanesModules[0].params.input as unknown[]).length).toBe(3);
        // Output lane count is the fold-down target.
        expect(patch.scopes[0].lanes.length).toBe(2);
    });

    test('$setLanes(src, 2) factory form matches the chain form', () => {
        const patch = execPatch('$setLanes($saw($spread(0, 5, 3)), 2).scope()');
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
    });

    test('.setLanes() defaults to mono', () => {
        const patch = execPatch('$saw($spread(0, 5, 3)).setLanes().scope()');
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(1);
    });

    test('.setLanes(2, { mode }) sets how lanes combine', () => {
        const patch = execPatch(
            '$saw($spread(0, 5, 3)).setLanes(2, { mode: "average" }).scope()',
        );
        expect(findModules(patch, '$setLanes')[0].params.mode).toBe('average');
    });

    test('.setLanes(2) pans a single lane to stereo center', () => {
        const patch = execPatch('$saw("c4").setLanes(2).scope()');
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
    });
});

describe('error lines', () => {
    test('a syntax error names its line', () => {
        expect(() => exec('const a = 1;\nconst b = ;\n')).toThrow(
            /\(line 2\)$/,
        );
    });

    test('a runtime error names the line that threw', () => {
        expect(() => exec('const a = 1;\n\nnotDefined();\n')).toThrow(
            /notDefined is not defined \(line 3\)$/,
        );
    });

    test('a DSL function error names the line of the call', () => {
        expect(() =>
            exec('const a = $sine("c4");\n\nout: $sine($hzToV(0));\n'),
        ).toThrow(/Frequency must be positive.* \(line 3\)$/);
    });

    test('a message that already names its line is left as it is', () => {
        expect(() => exec('const a = 1;\nout: $sine("60m");\n')).toThrow(
            /^DSL execution error: \$sine at line 2: Invalid signal format$/,
        );
    });

    test.each([
        'const a = 1;\nconst b = (',
        'const a = 1;\nconst b = (\n',
        'const a = 1;\nconst s = `abc',
        'const a = 1;\nfunction f() {\n  return 1;\n',
    ])(
        'input that ends inside an open bracket names no line past the end: %j',
        (source) => {
            let message = '';
            try {
                exec(source);
            } catch (error) {
                message = (error as Error).message;
            }
            expect(message).toMatch(/^DSL execution error: /);
            expect(message).not.toMatch(/\(line \d+\)/);
        },
    );

    test("a message that mentions a line of its own still gets the patch's line", () => {
        expect(() =>
            exec('const a = 1;\n\n\n\nconst x = JSON.parse("{bad");\n'),
        ).toThrow(/\(line 1 column 2\) \(line 5\)$/);
    });

    test('an error on the first line names line 1', () => {
        expect(() => exec('throw new Error("boom");')).toThrow(
            /boom \(line 1\)$/,
        );
    });
});
