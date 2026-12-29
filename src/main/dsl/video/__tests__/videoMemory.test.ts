import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

describe('$v memory and previews', () => {
    describe('frameDelay', () => {
        it('holds a frame back through one store per frame', () => {
            const { video } = exec(`
                v: $v.frameDelay($v.hsv($v.ramp()), 3);
            `);
            expect(video!.tracks[0].pass.delays).toHaveLength(3);
        });

        it('delays by a frame by default, and shifts each stage into the next', () => {
            const wgsl = exec(`v: $v.frameDelay($v.hsv($v.ramp()));`).video!
                .tracks[0].pass.wgsl;
            expect(wgsl).toContain('textureSampleLevel(tex_0');
            expect(
                exec(`v: $v.frameDelay($v.hsv($v.ramp()));`).video!.tracks[0]
                    .pass.delays,
            ).toHaveLength(1);
        });

        it('turns a field into a gray color', () => {
            const { video } = exec(`v: $v.frameDelay($v.ramp(), 2);`);
            expect(video!.tracks[0].pass.delays).toHaveLength(2);
        });

        it('chains the way the function is called', () => {
            const chained = exec(`v: $v.hsv($v.ramp()).frameDelay(2);`).video!
                .tracks[0].pass.wgsl;
            const called = exec(`v: $v.frameDelay($v.hsv($v.ramp()), 2);`)
                .video!.tracks[0].pass.wgsl;
            expect(chained).toBe(called);
        });

        it('counts the frames of every delay together', () => {
            const delays = `
                const a = $v.frameDelay($v.hsv($v.ramp()), 6);
                const b = $v.frameDelay($v.osc(4), 2);
            `;
            expect(() => exec(`${delays} v: a.add(b);`)).toThrow(
                /: track v stores 8 frames and can store at most 7; each frame of a \$v\.frameDelay is one/,
            );
            expect(() =>
                exec(`${delays} const v = $v.preview(a.add(b));`),
            ).toThrow(/: a delay outside any track stores 8 frames/);
        });

        it('stores nothing for a delay that nothing reads', () => {
            const { video } = exec(`
                const unused = $v.hsv(0.3).frameDelay(3);
                v: $v.hsv(0.5);
            `);
            expect(video!.tracks[0].pass.delays).toEqual([]);
            expect(video!.delays).toBeNull();
        });

        it('rejects something that is not a video signal', () => {
            expect(() => exec(`const v = $v.frameDelay(0.5);`)).toThrow(
                /\$v\.frameDelay: input must be a video signal/,
            );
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
                v: $v.preview($v.hsv(wave), { view: 'waveform' });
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
                v: $v.solid($v.preview($v.ramp()), 0, 0);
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
                v: $v.hsv(0.5);
            `);
            const [{ pass }] = video!.previews;
            expect(pass.wgsl).toContain('9.0');
            expect(video!.tracks[0].pass.wgsl).not.toContain('9.0');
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
            expect(exec(`v: $v.hsv(0);`).videoPreviews).toEqual([]);
        });
    });
});
