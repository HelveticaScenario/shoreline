import { describe, expect, it } from 'vitest';
import { VIDEO_CHAIN } from '../../../../shared/dsl/videoDocs';
import { VIDEO_CHAIN_METHODS, VIDEO_DIRECT_METHODS } from '../VideoOutput';
import { exec } from './videoExec';

describe('$v chaining', () => {
    it('documents exactly the methods a video signal chains with', () => {
        expect(
            [...VIDEO_CHAIN_METHODS, ...VIDEO_DIRECT_METHODS].sort(),
        ).toEqual(VIDEO_CHAIN.map((m) => m.name).sort());
    });

    describe('chaining', () => {
        const wgslOf = (source: string) =>
            exec(source).video!.tracks[0].pass.wgsl;

        it('compiles a chain to the same shader as nested calls', () => {
            const chained = wgslOf(`
                v: $v.osc(8).kaleid(6).hsv(0.9);
            `);
            const nested = wgslOf(`
                v: $v.hsv($v.kaleid($v.osc(8), 6), 0.9);
            `);
            expect(chained).toBe(nested);
        });

        it('treats rotate, scale and scroll as shorthand for warp', () => {
            const shorthand = wgslOf(`
                v: $v.ramp().rotate(0.1).scale(2).scroll(0.2, 0.3).hsv();
            `);
            const long = wgslOf(`
                v: $v.hsv($v.warp($v.warp($v.warp($v.ramp(), { rotate: 0.1 }), { zoom: 2 }), { shiftX: 0.2, shiftY: 0.3 }));
            `);
            expect(shorthand).toBe(long);
        });

        it('chains through operations on whole signals', () => {
            const wgsl = wgslOf(`
                v: $v.noise().hsv().mult($v.ramp('vertical')).invert();
            `);
            expect(wgsl).toMatch(/let v\d: vec4f = video_mult\(v\d, v\d\);/);
            expect(wgsl).toMatch(/video_invert\(v\d, 1\.0\)/);
        });

        it('returns nothing for a name that is not a chain function', () => {
            const { patch } = exec(`
                out: $sine($v.ramp().nope === undefined ? 100 : 200);
            `);
            const sine = patch.modules.find((m) => m.moduleType === '$sine');
            expect(JSON.stringify(sine?.params)).toContain('100');
        });

        it('previews and measures partway through a chain', () => {
            const { video, videoPreviews } = exec(`
                const wave = $v.osc(4).preview({ view: 'waveform' });
                const cv = wave.toCV({ size: 0.1 });
                v: wave.hsv();
            `);
            expect(videoPreviews.map((p) => p.view)).toEqual(['waveform']);
            expect(video!.previews.map((p) => p.cv !== undefined)).toEqual([
                false,
                true,
            ]);
        });

        it('reports errors with the $v function that failed', () => {
            expect(() => exec(`const v = $v.ramp().kaleid('six');`)).toThrow(
                /\$v\.kaleid: sides must be a number, a video signal or an audio signal/,
            );
            expect(() => exec(`const v = $v.ramp().hue('slow');`)).toThrow(
                /\$v\.hue: amount must be a number, a video signal or an audio signal/,
            );
        });

        describe('.wet', () => {
            it('crossfades the signal against the result', () => {
                const mixed = wgslOf(`
                    v: $v.hsv($v.ramp()).hue(0.25).wet(0.3);
                `);
                const long = wgslOf(`
                    const c = $v.hsv($v.ramp());
                    v: $v.mix(c, $v.hue(c, 0.25), 0.3);
                `);
                expect(mixed).toBe(long);
            });

            it('follows a function called with no arguments', () => {
                const mixed = wgslOf(`v: $v.hsv($v.ramp()).invert().wet(0.5);`);
                expect(mixed).toMatch(/mix\(v\d, v\d, clamp\(0\.5/);
            });

            it('mixes a gray result with a gray signal', () => {
                const wgsl = wgslOf(`
                    v: $v.osc(4).fold(2).wet(0.5).hsv();
                `);
                expect(wgsl).toMatch(/let v\d: vec4f = mix\(v\d, v\d, /);
            });

            it('defaults to half way', () => {
                expect(wgslOf(`v: $v.osc(4).fold(2).wet();`)).toBe(
                    wgslOf(`v: $v.osc(4).fold(2).wet(0.5);`),
                );
            });

            it('refuses a signal that was not chained', () => {
                expect(() => exec(`v: $v.osc(4).wet(0.5);`)).toThrow(
                    /wet: follows a chained function/,
                );
            });

            it('accepts a signal as the mix', () => {
                const { video } = exec(`
                    v: $v.hsv($v.ramp()).invert().wet($slider('Amount', 0.5, 0, 1));
                `);
                expect(video!.uniforms).toHaveLength(1);
            });
        });

        describe('.pipe', () => {
            it('calls a function with the signal', () => {
                const piped = wgslOf(`
                    v: $v.hsv($v.ramp()).pipe((c) => c.kaleid(5).hue(0.3));
                `);
                const long = wgslOf(`
                    v: $v.hue($v.kaleid($v.hsv($v.ramp()), 5), 0.3);
                `);
                expect(piped).toBe(long);
            });

            it('calls a function once per array element and returns the results', () => {
                const { video } = exec(`
                    const layers = $v.hsv($v.ramp()).pipe(
                        (c, sides) => c.kaleid(sides),
                        [3, 5, 7],
                    );
                    v: layers.reduce((sum, layer) => sum.add(layer.mult(0.3)), $v.solid(0, 0, 0));
                `);
                expect(
                    video!.tracks[0].pass.wgsl.match(
                        /video_kaleid\(uv, [357]\.0, 0\.0\)/g,
                    ),
                ).toHaveLength(3);
            });

            it('rejects something that is not a function or an array', () => {
                expect(() => exec(`const v = $v.ramp().pipe(3);`)).toThrow(
                    /pipe: expects a function/,
                );
                expect(() =>
                    exec(`const v = $v.ramp().pipe((s) => s, 3);`),
                ).toThrow(/pipe: the second argument must be an array/);
            });
        });

        describe('.pipeMix', () => {
            it('crossfades the signal against the function result, half way by default', () => {
                const mixed = wgslOf(`
                    v: $v.hsv($v.ramp()).pipeMix((c) => c.invert());
                `);
                const long = wgslOf(`
                    const c = $v.hsv($v.ramp());
                    v: $v.mix(c, $v.invert(c), 0.5);
                `);
                expect(mixed).toBe(long);
            });

            it('takes the mix as a signal', () => {
                const { video } = exec(`
                    v: $v.hsv($v.ramp()).pipeMix((c) => c.invert(), $v.time.osc(0.2));
                `);
                expect(video!.tracks[0].pass.wgsl).toContain('mix(');
            });

            it('rejects something that is not a function', () => {
                expect(() => exec(`const v = $v.ramp().pipeMix(3);`)).toThrow(
                    /pipeMix: expects a function/,
                );
            });
        });
    });

    describe('osc in a chain', () => {
        const wgslOf = (source: string) =>
            exec(source).video!.tracks[0].pass.wgsl;

        it('chains osc to the same shader as the nested call', () => {
            expect(
                wgslOf(`v: $v.ramp().osc(8, 0.5, 0, { shape: 'saw' });`),
            ).toBe(wgslOf(`v: $v.osc(8, 0.5, 0, { shape: 'saw' });`));
        });

        it('mixes an osc into the signal with wet', () => {
            expect(() => exec(`v: $v.ramp().osc(8).wet(0.5);`)).not.toThrow();
        });
    });

    describe('channel properties', () => {
        it('gives every signal its r, g, b and a as gray signals', () => {
            const { video } = exec(`
                const c = $v.hsv($v.ramp());
                v: $v.solid(c.b, c.r, c.g, $v.ramp().a);
            `);
            expect(video!.tracks[0].pass.wgsl).toMatch(
                /let v\d: vec4f = vec4f\(vec3f\(v\d\.a\), 1\.0\);/,
            );
        });
    });

    describe('tint', () => {
        it('colors a mask with a fixed hue, using the field as brightness', () => {
            const tinted = exec(`v: $v.ramp().tint(0.3, 0.8);`).video!.tracks[0]
                .pass.wgsl;
            const long = exec(`v: $v.hsv(0.3, 0.8, $v.ramp());`).video!
                .tracks[0].pass.wgsl;
            expect(tinted).toBe(long);
        });

        it('differs from hsv, which uses the field as the hue', () => {
            const tinted = exec(`v: $v.ramp().tint(0.3);`).video!.tracks[0].pass
                .wgsl;
            const hued = exec(`v: $v.ramp().hsv(0.3);`).video!.tracks[0].pass
                .wgsl;
            expect(tinted).not.toBe(hued);
        });

        it('defaults to a red of full saturation', () => {
            const tinted =
                exec(`v: $v.ramp().tint();`).video!.tracks[0].pass.wgsl;
            expect(tinted).toContain('hsv_to_rgb(0.0, 1.0, video_luma(v0))');
        });

        it('colors a color by its brightness', () => {
            expect(() => exec(`v: $v.hsv(0.2).tint(0.1);`)).not.toThrow();
        });
    });

    describe('channels and swizzles', () => {
        const wgslOf = (source: string) =>
            exec(source).video!.tracks[0].pass.wgsl;

        it('exposes the channels of a color as r, g and b', () => {
            const props = wgslOf(`
                const c = $v.hsv($v.ramp());
                v: $v.solid(c.b, c.r, c.g);
            `);
            const calls = wgslOf(`
                const c = $v.hsv($v.ramp());
                v: $v.solid($v.channel(c, 'b'), $v.channel(c, 'r'), $v.channel(c, 'g'));
            `);
            expect(props).toBe(calls);
        });

        it('takes the alpha and the brightness through $v.channel', () => {
            expect(wgslOf(`v: $v.channel($v.image('/a.png'), 'a');`)).toMatch(
                /vec4f\(vec3f\(v\d\.a\), 1\.0\)/,
            );
            expect(wgslOf(`v: $v.channel($v.hsv(0.3));`)).toMatch(
                /vec4f\(vec3f\(video_luma\(v\d\)\), 1\.0\)/,
            );
        });

        it('remaps the channels of a signal and keeps its alpha', () => {
            const wgsl = wgslOf(`v: $v.hsv($v.ramp()).swiz('gbr');`);
            expect(wgsl).toContain('return vec4f(c.gbr, c.a);');
            expect(wgsl).toMatch(/video_swizzle_gbr\(v\d\)/);
            expect(wgslOf(`v: $v.swiz($v.hsv($v.ramp()), 'aaa');`)).toContain(
                'return vec4f(c.aaa, c.a);',
            );
        });

        it('rejects a pattern that is not three channels', () => {
            for (const pattern of ["'rg'", "'rgba'", "'rgx'", '3']) {
                expect(() =>
                    exec(`const v = $v.swiz($v.hsv(0), ${pattern});`),
                ).toThrow(/\$v\.swiz: pattern must be three of r, g, b and a/);
            }
        });
    });
});
