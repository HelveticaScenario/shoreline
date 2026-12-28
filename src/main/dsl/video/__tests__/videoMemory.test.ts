import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

describe('$v memory and previews', () => {
    describe('feedback', () => {
        it('compiles an update function into a read and a write of one buffer', () => {
            const { video } = exec(`
                const seed = $v.shape(0.1);
                const trail = $v.feedback(
                    (prev) => $v.mix($v.hsv($v.time, 1, seed), prev, 0.9),
                    { zoom: 1.02, rotate: 0.005, edge: 'mirror' },
                );
                const v = $v.out(trail);
            `);
            expect(video!.screen!.delays).toHaveLength(1);
            expect(video!.screen!.wgsl).toContain(
                'textureSampleLevel(tex_0, tex_sampler',
            );
            expect(video!.screen!.wgsl).toContain('feedback_mirror');
        });

        it('numbers independent loops separately', () => {
            const { video } = exec(`
                const a = $v.feedback((prev) => $v.mix($v.hsv(0.1), prev, 0.5));
                const b = $v.feedback((prev) => $v.mix($v.hsv(0.6), prev, 0.5));
                const v = $v.out($v.mix(a, b));
            `);
            expect(video!.screen!.delays).toHaveLength(2);
        });

        it('lets a slider drive the transform', () => {
            const { video } = exec(`
                const v = $v.out($v.feedback(
                    (prev) => $v.mix($v.hsv(0.3), prev, 0.9),
                    { zoom: $slider('Zoom', 1, 0.9, 1.1) },
                ));
            `);
            expect(
                video!.uniforms.map((u) =>
                    u.kind === 'control' ? u.moduleId : u.kind,
                ),
            ).toEqual(['__slider_v/Zoom']);
        });

        it('drops a loop nothing reads', () => {
            const { video } = exec(`
                const unused = $v.feedback((prev) => $v.mix($v.hsv(0.3), prev, 0.9));
                const v = $v.out($v.hsv(0.5));
            `);
            expect(video!.screen!.delays).toEqual([]);
            expect(video!.delays).toBeNull();
        });

        it('stores no frame for an update that ignores the one before', () => {
            const { video } = exec(
                `const v = $v.feedback((prev) => $v.ramp()).out();`,
            );
            expect(video!.screen!.delays).toEqual([]);
        });

        it('accepts an update that returns a gray signal', () => {
            const { video } = exec(
                `const v = $v.feedback((prev) => prev.r).out();`,
            );
            expect(video!.screen!.delays).toHaveLength(1);
        });

        it('rejects an update that returns something else', () => {
            expect(() =>
                exec(`const v = $v.feedback((prev) => 'red');`),
            ).toThrow(/\$v\.feedback: update must return a video signal/);
        });

        it('rejects a non-function update', () => {
            expect(() => exec(`const v = $v.feedback($v.hsv(0));`)).toThrow(
                /\$v\.feedback: update must be a function/,
            );
        });

        it('rejects more loops than there are render targets', () => {
            const loops = Array.from(
                { length: 8 },
                () => `$v.feedback((p) => $v.mix($v.hsv(0), p, 0.5))`,
            ).reduce((a, b) => `$v.add(${a}, ${b})`);
            expect(() => exec(`const v = $v.out(${loops});`)).toThrow(
                /: the picture stores 8 frames and can store at most 7;/,
            );
            expect(() => exec(`const v = $v.preview(${loops});`)).toThrow(
                /: a delay outside the picture stores 8 frames/,
            );
        });
    });

    describe('frameDelay', () => {
        it('holds a frame back through one buffer per frame', () => {
            const { video } = exec(`
                const v = $v.out($v.frameDelay($v.hsv($v.ramp()), 3));
            `);
            expect(video!.screen!.delays).toHaveLength(3);
        });

        it('delays by a frame by default, and shifts each stage into the next', () => {
            const wgsl = exec(
                `const v = $v.out($v.frameDelay($v.hsv($v.ramp())));`,
            ).video!.screen!.wgsl;
            expect(wgsl).toContain('textureSampleLevel(tex_0');
            expect(
                exec(`const v = $v.out($v.frameDelay($v.hsv($v.ramp())));`)
                    .video!.screen!.delays,
            ).toHaveLength(1);
        });

        it('turns a field into a gray color', () => {
            const { video } = exec(
                `const v = $v.out($v.frameDelay($v.ramp(), 2));`,
            );
            expect(video!.screen!.delays).toHaveLength(2);
        });

        it('chains the way the function is called', () => {
            const chained = exec(
                `const v = $v.hsv($v.ramp()).frameDelay(2).out();`,
            ).video!.screen!.wgsl;
            const called = exec(
                `const v = $v.out($v.frameDelay($v.hsv($v.ramp()), 2));`,
            ).video!.screen!.wgsl;
            expect(chained).toBe(called);
        });

        it('counts together with feedback loops and buffers', () => {
            expect(() =>
                exec(`
                    const a = $v.frameDelay($v.hsv($v.ramp()), 6);
                    const b = $v.buffer();
                    const v = $v.out($v.feedback((prev) => $v.mix(a, prev, 2.5)).add(b.read()).write(b));
                `),
            ).toThrow(/: the picture stores 8 frames/);
        });

        it('rejects a delay that is not a whole number from 1 to 7', () => {
            for (const frames of ['0', '8', '1.5', "'two'"]) {
                expect(() =>
                    exec(`const v = $v.frameDelay($v.hsv(0), ${frames});`),
                ).toThrow(
                    /\$v\.frameDelay: frames must be a whole number from 1 to 7/,
                );
            }
        });
    });

    describe('previews', () => {
        it('records each preview call with its view and source line', () => {
            const result = exec(`
                const wave = $v.preview($v.osc(4));
                const v = $v.out($v.preview($v.hsv(wave), { view: 'waveform' }));
            `);
            expect(
                result.videoPreviews.map((p) => [
                    p.view,
                    p.sourceLocation?.line,
                ]),
            ).toEqual([
                ['image', expect.any(Number)],
                ['waveform', expect.any(Number)],
            ]);
            const [first, second] = result.videoPreviews;
            expect(second.sourceLocation!.line).toBe(
                first.sourceLocation!.line + 1,
            );
            expect(result.video!.previews).toHaveLength(2);
        });

        it('returns the signal it previews', () => {
            const { video } = exec(`
                const v = $v.out($v.solid($v.preview($v.ramp()), 0, 0));
            `);
            expect(video!.previews).toHaveLength(1);
        });

        it('shows black for a patch that only previews', () => {
            const { video } = exec(`const v = $v.preview($v.hsv($v.ramp()));`);
            expect(video).not.toBeNull();
            expect(video!.previews).toHaveLength(1);
        });

        it('keeps the nodes a preview reads even when the output ignores them', () => {
            const { video } = exec(`
                const p = $v.preview($v.osc(9));
                const v = $v.out($v.hsv(0.5));
            `);
            const [{ pass }] = video!.previews;
            expect(pass.wgsl).toContain('9.0');
            expect(video!.screen!.wgsl).not.toContain('9.0');
        });

        it('rejects an unknown view', () => {
            expect(() =>
                exec(`const v = $v.preview($v.ramp(), { view: 'histogram' });`),
            ).toThrow(
                /\$v\.preview: view must be one of image, waveform, vectorscope/,
            );
        });

        it('rejects something that is not a video signal', () => {
            expect(() => exec(`const v = $v.preview(0.5);`)).toThrow(
                /\$v\.preview: signal must be a video signal/,
            );
        });

        it('reports no previews for a patch without any', () => {
            expect(exec(`const v = $v.out($v.hsv(0));`).videoPreviews).toEqual(
                [],
            );
        });
    });
});
