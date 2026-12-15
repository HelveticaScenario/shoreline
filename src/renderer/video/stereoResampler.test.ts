import { describe, expect, it } from 'vitest';
import { StereoResampler } from './stereoResampler';

describe('StereoResampler', () => {
    it('returns input directly when input and output rates match', () => {
        const resampler = new StereoResampler(48_000, 48_000);
        const input = new Float32Array([0.1, -0.1, 0.5, -0.5]);
        const out = resampler.process(input);
        expect(out).toBe(input);
    });

    it('preserves stereo channel separation and DC level when upsampling 44.1 kHz to 48 kHz', () => {
        const resampler = new StereoResampler(44_100, 48_000);
        const inFrames = 4410; // 100 ms
        const input = new Float32Array(inFrames * 2);
        for (let i = 0; i < inFrames; i++) {
            input[i * 2] = 0.75;
            input[i * 2 + 1] = -0.25;
        }
        const out = resampler.process(input);
        const outFrames = out.length / 2;
        expect(outFrames).toBeGreaterThanOrEqual(4799);
        expect(outFrames).toBeLessThanOrEqual(4801);
        for (let i = 0; i < outFrames; i++) {
            expect(out[i * 2]).toBeCloseTo(0.75, 5);
            expect(out[i * 2 + 1]).toBeCloseTo(-0.25, 5);
        }
    });

    it('produces continuous output across chunk boundaries when downsampling 96 kHz to 48 kHz', () => {
        const resampler = new StereoResampler(96_000, 48_000);
        const totalIn = 200;
        const full = new Float32Array(totalIn * 2);
        for (let i = 0; i < totalIn; i++) {
            full[i * 2] = i / totalIn;
            full[i * 2 + 1] = -i / totalIn;
        }

        const chunkA = resampler.process(full.subarray(0, 100));
        const chunkB = resampler.process(full.subarray(100));
        const combined = new Float32Array(chunkA.length + chunkB.length);
        combined.set(chunkA, 0);
        combined.set(chunkB, chunkA.length);

        const singlePass = new StereoResampler(96_000, 48_000).process(full);
        expect(combined.length).toBe(singlePass.length);
        for (let i = 0; i < combined.length; i++) {
            expect(combined[i]).toBeCloseTo(singlePass[i], 5);
        }
    });
});
