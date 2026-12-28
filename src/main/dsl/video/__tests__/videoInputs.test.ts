import { describe, expect, it } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { buildDeclarations } from '../../typescriptLibGen';
import { exec } from './videoExec';

describe('$v inputs from the audio graph', () => {
    describe('control-bound inputs', () => {
        it('binds a slider to a uniform slot carrying its current value', () => {
            const { video } = exec(`
                const freq = $slider('Freq', 4, 1, 10);
                const v = $v.out($v.solid($v.osc(freq), 0, 0));
            `);
            expect(video!.uniforms).toEqual([
                {
                    kind: 'control',
                    slot: 0,
                    moduleId: '__slider_freq/Freq',
                    value: 4,
                },
            ]);
            expect(video!.screen!.wgsl).toContain('u.slots[0][0]');
        });

        it('shares one slot between every use of a control', () => {
            const { video } = exec(`
                const amt = $slider('Amt', 0.5, 0, 1);
                const a = $v.osc(3, amt);
                const v = $v.out($v.solid(a, amt, $slider('Other', 1, 0, 2)));
            `);
            expect(
                video!.uniforms.map((u) =>
                    u.kind === 'control' ? u.moduleId : u.kind,
                ),
            ).toEqual(['__slider_amt/Amt', '__slider_v/Other']);
        });

        it('binds a button as 0 until pressed', () => {
            const { video } = exec(`
                const v = $v.out($v.solid($btn('Flash'), 0, 0));
            `);
            expect(video!.uniforms).toEqual([
                {
                    kind: 'control',
                    slot: 0,
                    moduleId: '__button_v/Flash',
                    value: 0,
                },
            ]);
        });
    });

    describe('audio-signal inputs', () => {
        const taps = (source: string) =>
            exec(source).patch.modules.filter(
                (m) => m.moduleType === '_videoTap',
            );

        it('publishes an audio signal through a tap bound to a uniform slot', () => {
            const result = exec(`
                const v = $v.out($v.solid($sine('1hz').range(0, 1), 0, 0));
            `);
            expect(result.video!.uniforms).toEqual([
                { kind: 'tap', slot: 0, tap: 0, value: 0 },
            ]);
            expect(result.video!.screen!.wgsl).toContain('u.slots[0][0]');
            const [tap] = result.patch.modules.filter(
                (m) => m.moduleType === '_videoTap',
            );
            expect(tap.params).toMatchObject({ slot: 0 });
        });

        it('shares one tap between every use of a signal', () => {
            const found = taps(`
                const lfo = $sine('1hz').range(0, 1);
                const v = $v.out($v.solid(lfo, $v.osc(lfo), 0));
            `);
            expect(found).toHaveLength(1);
        });

        it('gives different signals different taps', () => {
            const { video } = exec(`
                const a = $sine('1hz').range(0, 1);
                const b = $saw('2hz').range(0, 1);
                const v = $v.out($v.solid(a, b, 0));
            `);
            expect(
                video!.uniforms.map((u) => u.kind === 'tap' && u.tap),
            ).toEqual([0, 1]);
        });

        it('uses a control directly rather than through a tap', () => {
            expect(
                taps(
                    `const v = $v.out($v.solid($slider('Level', 1, 0, 1), 0, 0));`,
                ),
            ).toHaveLength(0);
        });

        it('sums a signal of several channels through one tap', () => {
            const found = taps(`
                const pair = $c($sine('1hz'), $sine('2hz'));
                const v = $v.out($v.solid(pair, $v.osc(pair), 0));
            `);
            expect(found).toHaveLength(1);
            expect(found[0].params.input).toHaveLength(2);
        });

        it('shares a tap between a one-channel collection and its output', () => {
            const found = taps(`
                const lfo = $sine('1hz');
                const v = $v.out($v.solid(lfo, $c(lfo), 0));
            `);
            expect(found).toHaveLength(1);
        });

        it('rejects more signals than the engine has taps', () => {
            const reads = Array.from(
                { length: 65 },
                (_, i) => `$v.osc($sine(${i + 1}))`,
            ).join(', ');
            expect(() =>
                exec(
                    `const f = [${reads}]; const v = $v.out($v.solid(f[0], 0, 0));`,
                ),
            ).toThrow(/at most 64 audio signals/);
        });

        it('keeps the internal video modules out of the user namespace', () => {
            expect(() =>
                exec(`const v = _videoTap($sine('1hz'), 0);`),
            ).toThrow();
            expect(() => exec(`const v = _videoPlayhead(0);`)).toThrow();
        });
    });

    it('does not declare internal video modules in the DSL typings', () => {
        const lib = buildDeclarations(schemas as never).libSource;
        expect(lib).not.toContain('_videoTap');
        expect(lib).not.toContain('_videoPlayhead');
    });

    describe('patterns', () => {
        it('takes a pattern as an audio signal', () => {
            const { video } = exec(
                `const v = $v.out($v.hsv($('0 1.25 2.5'), 5, 5));`,
            );
            expect(video!.uniforms.map((u) => u.kind)).toEqual(['tap']);
        });

        it.each([
            `const v = $v.out($v.hsv($v.fromAudio($('0 1'))));`,
            `const v = $scopeXY($stereo($('c3 e3'), $sine('c4')))`,
            `const v = $v.scopeXY($stereo($sine('c4'), $sine('g4')), { persistence: $('0.2 0.9') }).out()`,
        ])('plays a pattern through its $cycle: %s', (source) => {
            const { patch } = exec(source);
            expect(
                patch.modules.filter((m) => m.moduleType === '$cycle').length,
            ).toBe(1);
        });
    });

    describe('fromAudio', () => {
        it('reads a window of an audio signal along the horizontal ramp', () => {
            const { video, patch } = exec(`
                const v = $v.out($v.solid($v.fromAudio($sine('110hz'), $v.ramp(), { samples: 256 }), 0, 0));
            `);
            expect(video!.histories).toEqual([
                { samples: 256, tap: 0, trigger: true },
            ]);
            expect(video!.screen!.wgsl).toContain('history_sample(tex_0, 0, ');
            expect(
                patch.modules.filter((m) => m.moduleType === '_videoTap'),
            ).toHaveLength(1);
        });

        it('defaults to the horizontal ramp and 512 samples', () => {
            const { video } = exec(
                `const v = $v.out($v.solid($v.fromAudio($saw('55hz')), 0, 0));`,
            );
            expect(video!.histories[0]).toMatchObject({
                samples: 512,
                trigger: true,
            });
            expect(video!.screen!.wgsl).toContain(
                'let v0: vec4f = vec4f(vec3f(uv.x), 1.0);',
            );
        });

        it('shares a row between identical reads and a tap with value reads', () => {
            const { video, patch } = exec(`
                const lfo = $sine('2hz');
                const a = $v.fromAudio(lfo);
                const b = $v.fromAudio(lfo, $v.ramp('vertical'));
                const v = $v.out($v.solid(a, b, lfo));
            `);
            expect(video!.histories).toHaveLength(1);
            expect(
                patch.modules.filter((m) => m.moduleType === '_videoTap'),
            ).toHaveLength(1);
            expect(video!.uniforms.map((u) => u.kind)).toEqual(['tap']);
        });

        it('gives a different window length its own row', () => {
            const { video } = exec(`
                const lfo = $sine('2hz');
                const v = $v.out($v.solid($v.fromAudio(lfo, 0.5, { samples: 64 }), $v.fromAudio(lfo, 0.5, { samples: 128 }), 0));
            `);
            expect(video!.histories.map((h) => h.samples)).toEqual([64, 128]);
        });

        it('rejects a window outside the ring', () => {
            expect(() =>
                exec(
                    `const v = $v.fromAudio($sine('1hz'), 0.5, { samples: 5000 });`,
                ),
            ).toThrow(
                /\$v\.fromAudio: samples must be an integer from 2 to 4096/,
            );
            expect(() =>
                exec(
                    `const v = $v.fromAudio($sine('1hz'), 0.5, { samples: 1.5 });`,
                ),
            ).toThrow(/samples must be an integer/);
        });

        it('rejects a video signal', () => {
            expect(() => exec(`const v = $v.fromAudio($v.ramp());`)).toThrow(
                /\$v\.fromAudio: signal must be an audio signal/,
            );
        });

        it('shows the sum of a signal of several channels', () => {
            const { patch, video } = exec(
                `const v = $v.out($v.fromAudio($c($sine('1hz'), $sine('2hz'))));`,
            );
            expect(video!.histories).toHaveLength(1);
            const [tap] = patch.modules.filter(
                (m) => m.moduleType === '_videoTap',
            );
            expect(tap.params.input).toHaveLength(2);
        });
    });

    describe('toCV', () => {
        it('returns a 0..1 audio signal fed by a region of the video', () => {
            const result = exec(`
                const level = $v.toCV($v.ramp(), { x: 0.25, y: 0.75, size: 0.1 });
                out: $sine(level.range(100, 200));
                const v = $v.out($v.hsv(0.5));
            `);
            expect(result.video!.previews.map((p) => p.cv)).toEqual([
                { id: '__videoCV_0', size: 0.1, x: 0.25, y: 0.75 },
            ]);
            const cv = result.patch.modules.find((m) => m.id === '__videoCV_0');
            expect(cv?.moduleType).toBe('$signal');
        });

        it('defaults to the whole frame', () => {
            const { video } = exec(`
                const cv = $v.toCV($v.ramp());
                const v = $v.out($v.hsv(0.5));
            `);
            expect(video!.previews[0].cv).toMatchObject({
                size: 0.5,
                x: 0.5,
                y: 0.5,
            });
        });

        it('numbers its preview slots among the editor previews', () => {
            const { video, videoPreviews } = exec(`
                const p = $v.preview($v.ramp());
                const cv = $v.toCV($v.ramp('vertical'));
                const v = $v.out($v.preview($v.hsv(0.5), { view: 'vectorscope' }));
            `);
            expect(videoPreviews.map((p) => p.index)).toEqual([0, 2]);
            expect(video!.previews.map((p) => p.cv?.id)).toEqual([
                undefined,
                '__videoCV_0',
                undefined,
            ]);
        });

        it('closes the loop: video drives audio drives video', () => {
            const { video } = exec(`
                const level = $v.toCV($v.ramp(), { x: 0.9, size: 0.02 });
                const v = $v.out($v.solid(level, level, level));
            `);
            expect(video!.uniforms.map((u) => u.kind)).toEqual(['tap']);
            expect(video!.previews.map((p) => p.cv !== undefined)).toEqual([
                true,
            ]);
        });

        it('rejects a region that is empty or not finite', () => {
            expect(() =>
                exec(`const v = $v.toCV($v.ramp(), { size: 0 });`),
            ).toThrow(/\$v\.toCV: size must be greater than 0/);
            expect(() =>
                exec(`const v = $v.toCV($v.ramp(), { x: 'left' });`),
            ).toThrow(/\$v\.toCV: x must be a finite number/);
        });

        it('rejects something that is not a video signal', () => {
            expect(() => exec(`const v = $v.toCV(0.5);`)).toThrow(
                /\$v\.toCV: signal must be a video signal/,
            );
        });
    });
});
