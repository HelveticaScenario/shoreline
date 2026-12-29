import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';
import { shade } from './wgslEval';

describe('$v in the DSL executor', () => {
    it('returns no video shader when the patch shows no picture', () => {
        expect(exec(`const v = $v.ramp();`).video).toBeNull();
    });

    it('compiles the graph reachable from a track', () => {
        const patch = (unused: string) => `
            const x = $v.ramp('horizontal');
            const wave = $v.osc(4, $v.time, 0, { shape: 'triangle', input: x });
            ${unused}
            v: $v.solid(wave, 0.5, 1);
        `;
        const { wgsl } = exec(patch(`const unused = $v.ramp('vertical');`))
            .video!.tracks[0].pass;
        expect(wgsl).toBe(exec(patch('')).video!.tracks[0].pass.wgsl);
        const red = (x: number, y: number, time = 0) =>
            (shade(wgsl, [x, y], { time }) as number[])[0];
        expect(red(0.25, 0.2)).toBeCloseTo(1, 6);
        expect(red(0.25, 0.9)).toBeCloseTo(1, 6);
        expect(red(0.125, 0.2)).toBeCloseTo(0, 6);
        expect(red(0.25, 0.2, 0.5)).toBeCloseTo(0, 6);
        expect((shade(wgsl, [0.3, 0.6]) as number[]).slice(1)).toEqual([
            0.5, 1, 1,
        ]);
    });

    it('draws a generator at the position of each pixel unless told otherwise', () => {
        const implicit = exec(`v: $v.osc(4);`).video!.tracks[0].pass.wgsl;
        const explicit = exec(
            `v: $v.osc(4, 0, 0, { input: $v.ramp('horizontal') });`,
        ).video!.tracks[0].pass.wgsl;
        expect(implicit).toBe(explicit);
        expect(implicit).toContain('vec4f(vec3f(uv.x), 1.0)');
    });

    it('rejects a non-numeric argument', () => {
        expect(() => exec(`const v = $v.osc('fast');`)).toThrow(
            /\$v\.osc: freq must be a number, a video signal or an audio signal/,
        );
    });

    it('names the spelled-out parameter of hsv that failed', () => {
        expect(() => exec(`const v = $v.hsv(0, 'full');`)).toThrow(
            /\$v\.hsv: saturation must be a number, a video signal or an audio signal/,
        );
    });

    it('reports an invalid enumerated option', () => {
        expect(() => exec(`v: $v.solid($v.ramp('z'), 0, 0);`)).toThrow(
            /param "axis" must be one of/,
        );
    });

    it('gives every documented member of $v a value', () => {
        let missing = '';
        try {
            exec(
                `const _ = (() => { throw new Error('missing:' + Object.keys($v).filter((k) => $v[k] === undefined).join(',')); })();`,
            );
        } catch (error) {
            missing = (error as Error).message
                .split('missing:')[1]
                .replace(/ \(line \d+\)$/, '');
        }
        expect(missing).toBe('');
    });

    describe('output', () => {
        it('has an output when a label shows a picture', () => {
            expect(exec(`v: $v.ramp();`).video!.tracks).toHaveLength(1);
        });

        it('has no output when a patch only previews', () => {
            const { video } = exec(`const v = $v.ramp().preview();`);
            expect(video).not.toBeNull();
            expect(video!.tracks).toEqual([]);
        });
    });

    describe('range', () => {
        const wgslOf = (source: string) =>
            exec(source).video!.tracks[0].pass.wgsl;

        it('maps each channel from 0 to 1 onto min to max', () => {
            const wgsl = wgslOf(`
                v: $v.hsv($v.ramp('angular', { zoom: $v.time.osc(1).range(1, 3) }));
            `);
            expect(wgsl).toContain('return vec4f(lo + x * (hi - lo), c.a);');
            expect(wgsl).toMatch(/video_range\(v\d+, 1\.0, 3\.0\)/);
        });

        it('has range as a method of a signal and as $v.range', () => {
            const method = wgslOf(`v: $v.hsv($v.ramp().range(0, 0.5));`);
            const call = wgslOf(`v: $v.hsv($v.range($v.ramp(), 0, 0.5));`);
            expect(method).toBe(call);
        });

        it('rescales a color channel by channel', () => {
            expect(wgslOf(`v: $v.hsv(0.3).range(0.2, 0.8);`)).toMatch(
                /video_range\(v\d+, 0\.2, 0\.8\)/,
            );
        });
    });
});
