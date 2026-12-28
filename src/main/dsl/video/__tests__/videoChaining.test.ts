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
        const wgslOf = (source: string) => exec(source).video!.screen!.wgsl;

        it('compiles a chain to the same shader as nested calls', () => {
            const chained = wgslOf(`
                const v = $v.osc(8).kaleid(6).hsv(0.9).out();
            `);
            const nested = wgslOf(`
                const v = $v.out($v.hsv($v.kaleid($v.osc(8), 6), 0.9));
            `);
            expect(chained).toBe(nested);
        });

        it('treats rotate, scale and scroll as shorthand for warp', () => {
            const shorthand = wgslOf(`
                const v = $v.ramp().rotate(0.1).scale(2).scroll(0.2, 0.3).hsv().out();
            `);
            const long = wgslOf(`
                const v = $v.out($v.hsv($v.warp($v.warp($v.warp($v.ramp(), { rotate: 0.1 }), { zoom: 2 }), { shiftX: 0.2, shiftY: 0.3 })));
            `);
            expect(shorthand).toBe(long);
        });

        it('chains through operations on whole signals', () => {
            const wgsl = wgslOf(`
                const v = $v.noise().hsv().mult($v.ramp('vertical')).invert().out();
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
                const v = wave.hsv().out();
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
                    const v = $v.hsv($v.ramp()).hue(0.25).wet(0.3).out();
                `);
                const long = wgslOf(`
                    const c = $v.hsv($v.ramp());
                    const v = $v.out($v.mix(c, $v.hue(c, 0.25), 0.3));
                `);
                expect(mixed).toBe(long);
            });

            it('follows a function called with no arguments', () => {
                const mixed = wgslOf(
                    `const v = $v.hsv($v.ramp()).invert().wet(0.5).out();`,
                );
                expect(mixed).toMatch(/mix\(v\d, v\d, clamp\(0\.5/);
            });

            it('mixes a gray result with a gray signal', () => {
                const wgsl = wgslOf(`
                    const v = $v.osc(4).fold(2).wet(0.5).hsv().out();
                `);
                expect(wgsl).toMatch(/let v\d: vec4f = mix\(v\d, v\d, /);
            });

            it('defaults to half way', () => {
                expect(wgslOf(`const v = $v.osc(4).fold(2).wet().out();`)).toBe(
                    wgslOf(`const v = $v.osc(4).fold(2).wet(0.5).out();`),
                );
            });

            it('refuses a signal that was not chained', () => {
                expect(() =>
                    exec(`const v = $v.osc(4).wet(0.5).out();`),
                ).toThrow(/wet: follows a chained function/);
            });

            it('accepts a signal as the mix', () => {
                const { video } = exec(`
                    const v = $v.hsv($v.ramp()).invert().wet($slider('Amount', 0.5, 0, 1)).out();
                `);
                expect(video!.uniforms).toHaveLength(1);
            });
        });

        describe('.pipe', () => {
            it('calls a function with the signal', () => {
                const piped = wgslOf(`
                    const v = $v.hsv($v.ramp()).pipe((c) => c.kaleid(5).hue(0.3)).out();
                `);
                const long = wgslOf(`
                    const v = $v.out($v.hue($v.kaleid($v.hsv($v.ramp()), 5), 0.3));
                `);
                expect(piped).toBe(long);
            });

            it('calls a function once per array element and returns the results', () => {
                const { video } = exec(`
                    const layers = $v.hsv($v.ramp()).pipe(
                        (c, sides) => c.kaleid(sides),
                        [3, 5, 7],
                    );
                    const v = $v.out(layers.reduce((sum, layer) => sum.add(layer.mult(0.3))));
                `);
                expect(
                    video!.screen!.wgsl.match(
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
                    const v = $v.hsv($v.ramp()).pipeMix((c) => c.invert()).out();
                `);
                const long = wgslOf(`
                    const c = $v.hsv($v.ramp());
                    const v = $v.out($v.mix(c, $v.invert(c), 0.5));
                `);
                expect(mixed).toBe(long);
            });

            it('takes the mix as a signal', () => {
                const { video } = exec(`
                    const v = $v.hsv($v.ramp()).pipeMix((c) => c.invert(), $v.time.osc(0.2)).out();
                `);
                expect(video!.screen!.wgsl).toContain('mix(');
            });

            it('rejects something that is not a function', () => {
                expect(() => exec(`const v = $v.ramp().pipeMix(3);`)).toThrow(
                    /pipeMix: expects a function/,
                );
            });
        });
    });

    describe('osc and out in a chain', () => {
        const wgslOf = (source: string) => exec(source).video!.screen!.wgsl;

        it('chains osc to the same shader as the nested call', () => {
            expect(
                wgslOf(
                    `const v = $v.ramp().osc(8, 0.5, 0, { shape: 'saw' }).out();`,
                ),
            ).toBe(
                wgslOf(
                    `const v = $v.out($v.osc(8, 0.5, 0, { shape: 'saw' }));`,
                ),
            );
        });

        it('mixes an osc into the signal with wet', () => {
            expect(() =>
                exec(`const v = $v.ramp().osc(8).wet(0.5).out();`),
            ).not.toThrow();
        });

        it('returns the signal from out, so the chain can go on', () => {
            const once = wgslOf(`const v = $v.ramp().hsv().out();`);
            const twice = wgslOf(`
                const c = $v.ramp().hsv().out();
                const d = c.invert();
            `);
            expect(twice).toBe(once);
        });

        it('returns the input from $v.out and keeps the last call as the picture', () => {
            const { video } = exec(`
                const a = $v.out($v.solid(5, 0, 0));
                const v = $v.out(a.invert());
            `);
            expect(video!.screen!.wgsl).toContain('1.0 - ');
        });
    });

    describe('channel properties', () => {
        it('gives every signal its r, g, b and a as gray signals', () => {
            const { video } = exec(`
                const c = $v.hsv($v.ramp());
                const v = $v.out($v.solid(c.b, c.r, c.g, $v.ramp().a));
            `);
            expect(video!.screen!.wgsl).toMatch(
                /let v\d: vec4f = vec4f\(vec3f\(v\d\.a\), 1\.0\);/,
            );
        });
    });

    describe('tint', () => {
        it('colors a mask with a fixed hue, using the field as brightness', () => {
            const tinted = exec(`const v = $v.ramp().tint(0.3, 0.8).out();`)
                .video!.screen!.wgsl;
            const long = exec(`const v = $v.out($v.hsv(0.3, 0.8, $v.ramp()));`)
                .video!.screen!.wgsl;
            expect(tinted).toBe(long);
        });

        it('differs from hsv, which uses the field as the hue', () => {
            const tinted = exec(`const v = $v.ramp().tint(0.3).out();`).video!
                .screen!.wgsl;
            const hued = exec(`const v = $v.ramp().hsv(0.3).out();`).video!
                .screen!.wgsl;
            expect(tinted).not.toBe(hued);
        });

        it('defaults to a red of full saturation', () => {
            const tinted = exec(`const v = $v.ramp().tint().out();`).video!
                .screen!.wgsl;
            expect(tinted).toContain('hsv_to_rgb(0.0, 1.0, video_luma(v0))');
        });

        it('colors a color by its brightness', () => {
            expect(() =>
                exec(`const v = $v.hsv(0.2).tint(0.1).out();`),
            ).not.toThrow();
        });
    });

    describe('channels and swizzles', () => {
        const wgslOf = (source: string) => exec(source).video!.screen!.wgsl;

        it('exposes the channels of a color as r, g and b', () => {
            const props = wgslOf(`
                const c = $v.hsv($v.ramp());
                const v = $v.out($v.solid(c.b, c.r, c.g));
            `);
            const calls = wgslOf(`
                const c = $v.hsv($v.ramp());
                const v = $v.out($v.solid($v.channel(c, 'b'), $v.channel(c, 'r'), $v.channel(c, 'g')));
            `);
            expect(props).toBe(calls);
        });

        it('takes the alpha and the brightness through $v.channel', () => {
            expect(
                wgslOf(
                    `const v = $v.out($v.channel($v.image('/a.png'), 'a'));`,
                ),
            ).toMatch(/vec4f\(vec3f\(v\d\.a\), 1\.0\)/);
            expect(
                wgslOf(`const v = $v.out($v.channel($v.hsv(0.3)));`),
            ).toMatch(/vec4f\(vec3f\(video_luma\(v\d\)\), 1\.0\)/);
        });

        it('remaps the channels of a signal and keeps its alpha', () => {
            const wgsl = wgslOf(
                `const v = $v.hsv($v.ramp()).swiz('gbr').out();`,
            );
            expect(wgsl).toContain('return vec4f(c.gbr, c.a);');
            expect(wgsl).toMatch(/video_swizzle_gbr\(v\d\)/);
            expect(
                wgslOf(`const v = $v.out($v.swiz($v.hsv($v.ramp()), 'aaa'));`),
            ).toContain('return vec4f(c.aaa, c.a);');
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
