/** $super, the utility modules, $buffer and $delay build the graphs they document. */

import { describe, expect, test } from 'vitest';
import type { PatchGraph } from '@modular/core';
import { runPatch } from './runPatch';
import { cable, execPatch, findModules, params } from './patchQueries';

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
        expect(() => runPatch("lead: $super('c3', (f) => $saw(f), 7)")).toThrow(
            /options must be an object/,
        );
    });

    test('$super needs a voice callback', () => {
        expect(() => runPatch("lead: $super('c3', $saw('c3'))")).toThrow(
            /builds one voice/,
        );
    });

    test('$remap takes its output range, then its input range', () => {
        const patch = execPatch('out: $remap($sine("C4"), 0, 1, -5, 5)');
        expect(params(patch, '$remap')).toEqual({
            input: [cable('out/$sine-1', 'sin')],
            outMin: 0,
            outMax: 1,
            inMin: -5,
            inMax: 5,
        });
    });

    test('$curve takes its exponent', () => {
        const patch = execPatch('out: $curve($sine("C4"), 2)');
        expect(params(patch, '$curve')).toEqual({
            input: [cable('out/$sine-1', 'sin')],
            exp: 2,
        });
    });

    test('$sah samples its input on the trigger', () => {
        const patch = execPatch(
            'out: $sah($noise("white"), $clock._beatTrigger)',
        );
        expect(params(patch, '$sah')).toEqual({
            input: [cable('out/$noise-1')],
            trigger: [cable('ROOT_CLOCK', 'beatTrigger')],
        });
    });

    test('$slew takes its rise and fall times', () => {
        const patch = execPatch(
            'out: $slew($clock._beatTrigger, { rise: 0.01, fall: 0.02 })',
        );
        expect(params(patch, '$slew')).toEqual({
            input: [cable('ROOT_CLOCK', 'beatTrigger')],
            rise: 0.01,
            fall: 0.02,
        });
    });

    test('$quantizer turns a scale name into the V/Oct of its notes', () => {
        const patch = execPatch('out: $quantizer($sine("C4"), "C(major)")');
        expect(params(patch, '$quantizer')).toEqual({
            input: [cable('out/$sine-1', 'sin')],
            scale: [0, 2, 4, 5, 7, 9, 11].map((semitone) => semitone / 12),
        });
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

    test('$clockDivider takes its division', () => {
        const patch = execPatch('out: $clockDivider($clock._beatTrigger, 4)');
        expect(params(patch, '$clockDivider')).toEqual({
            input: [cable('ROOT_CLOCK', 'beatTrigger')],
            division: 4,
        });
    });

    test('$math binds each variable of its expression to a signal', () => {
        const patch = execPatch(
            'out: $math("sin(x * 3.14159)", { x: $sine("C4")[0] })',
        );
        expect(params(patch, '$math')).toEqual({
            expression: 'sin(x * 3.14159)',
            x: [cable('out/$sine-1', 'sin')],
        });
    });

    test('$bufRead reads the buffer it is given', () => {
        const patch = execPatch(
            'const buf = $buffer($sine("C4"), 0.25)\nout: $bufRead(buf, 0)',
        );
        expect(params(patch, '$bufRead')).toEqual({
            buffer: {
                type: 'buffer_ref',
                module: 'buf/$buffer-1',
                port: 'buffer',
                lanes: 1,
                // A quarter of a second at 48 kHz.
                frameCount: 12_000,
            },
            frame: 0,
        });
    });
});

describe('$buffer()', () => {
    test('creates a buffer module and returns a buffer_ref', () => {
        expect(() =>
            runPatch(`
                const buf = $buffer($sine("C4"), 0.5);
                const _ = (() => {
                    if (buf.type !== 'buffer_ref') {
                        throw new Error('expected type "buffer_ref", got ' + buf.type);
                    }
                    if (buf.frameCount !== 24000) {
                        throw new Error('expected frameCount 24000, got ' + String(buf.frameCount));
                    }
                    if (buf.port !== 'buffer') {
                        throw new Error('expected port "buffer", got ' + buf.port);
                    }
                })();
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
        expect(() => runPatch('$buffer($sine("C4"), 0)')).toThrow(
            /lengthSeconds must be greater than 0/,
        );
    });

    test('derives the $buffer module id from its binding and rejects explicit id', () => {
        const patch = execPatch(
            'const myBuf = $buffer($sine("C4"), 0.5)\nout: $bufRead(myBuf, 0)',
        );
        const buffers = findModules(patch, '$buffer');
        expect(buffers.length).toBe(1);
        expect(buffers[0].id).toBe('myBuf/$buffer-1');
        expect(() =>
            execPatch(
                'const buf = $buffer($sine("C4"), 0.5, { id: "myBuf" })\nout: $bufRead(buf, 0)',
            ),
        ).toThrow(/explicit `id` is not allowed/);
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
