/** Global settings, the built-in clock and inputs, and the $phase helpers. */

import { describe, expect, test } from 'vitest';
import { loadWav, runFailure, runPatch } from './runPatch';
import { execPatch, findModules } from './patchQueries';

describe('global settings', () => {
    test('$setTempo sets the tempo in beats per minute', () => {
        const clock = execPatch('$setTempo(140)').modules.find(
            (m) => m.id === 'ROOT_CLOCK',
        );
        expect(clock?.params.tempo).toBe(140);
    });

    test('$setTempo rejects a non-finite tempo with a pointer to $setTempo', () => {
        expect(() => execPatch('$setTempo(NaN)')).toThrow(
            /\$setTempo: tempo must be a finite number greater than 0/,
        );
        expect(() => execPatch('$setTempo(Infinity)')).toThrow(/\$setTempo/);
    });

    test('$setTempo rejects zero and negative tempos', () => {
        expect(runFailure('$setTempo(0)')).toBe(
            'DSL execution error: $setTempo: tempo must be a finite number greater than 0, got 0 (line 1)',
        );
        expect(runFailure('$setTempo(-120)')).toBe(
            'DSL execution error: $setTempo: tempo must be a finite number greater than 0, got -120 (line 1)',
        );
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

describe('built-in modules', () => {
    test('$input is available', () => {
        const patch = execPatch('out: $input[0]');
        expect(patch.modules.find((m) => m.id === 'ROOT_INPUT')).toBeDefined();
    });

    test('$input is as wide as the reported input device', () => {
        const rootInputWidth = (lanes: number | undefined): number => {
            const patch = runPatch('out: $input[0]', {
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
            const patch = runPatch('out: $input', {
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

describe('$phase helpers', () => {
    function execWithWavs(source: string) {
        return runPatch(source, {
            loaders: { wav: loadWav },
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
