import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioInputs } from './AudioInputs';

const device = {
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    queue: { writeTexture() {} },
} as unknown as GPUDevice;

const history = (tap: number) => ({ samples: 4, tap, trigger: false });
const chunk = (tap: number) => ({
    sampleRate: 48_000,
    samples: Float32Array.from([1, 2, 3, 4]),
    head: 4,
    tap,
});

describe('AudioInputs.reset', () => {
    beforeEach(() => {
        vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4 });
    });

    it('keeps the samples of a slot whose stamp is unchanged', () => {
        const inputs = new AudioInputs(device);
        inputs.reset([history(0), history(1)], [7, 8]);
        inputs.push([chunk(0), chunk(1)]);
        const forgotten = inputs.reset([history(0), history(1)], [7, 9]);
        expect(forgotten).toEqual([1]);
        inputs.advance(0);
        expect(
            inputs.ready({ histories: [history(0)], tapSlots: [] } as never),
        ).toBe(true);
        expect(
            inputs.ready({ histories: [history(1)], tapSlots: [] } as never),
        ).toBe(false);
    });

    it('lists the slots a shader newly uses as needing a fresh read', () => {
        const inputs = new AudioInputs(device);
        inputs.reset([history(0)], [7]);
        inputs.push([chunk(0)]);
        expect(inputs.reset([history(0), history(2)], [7, 0, 4])).toEqual([2]);
    });

    it('forgets everything for a shader without stamps', () => {
        const inputs = new AudioInputs(device);
        inputs.reset([history(0)], [7]);
        inputs.push([chunk(0)]);
        expect(inputs.reset([history(0)])).toEqual([0]);
    });

    it('forgets everything when cleared', () => {
        const inputs = new AudioInputs(device);
        inputs.reset([history(0)], [7]);
        inputs.push([chunk(0)]);
        inputs.clear();
        expect(
            inputs.ready({ histories: [history(0)], tapSlots: [] } as never),
        ).toBe(false);
    });

    it('ignores inactive or invalid-rate chunks and caps the clock to lagging streams', () => {
        const inputs = new AudioInputs(device);
        inputs.reset([history(0), history(1)], [7, 8]);
        // Push an inactive tap (slot 5), a zero-rate chunk, and active taps 0 and 1.
        inputs.push([
            {
                head: 9999,
                sampleRate: 48_000,
                samples: Float32Array.from([9, 9, 9, 9]),
                tap: 5,
            },
            {
                head: 4,
                sampleRate: 0,
                samples: Float32Array.from([1, 2, 3, 4]),
                tap: 0,
            },
            chunk(0),
            chunk(1),
        ]);
        inputs.advance(0);
        expect(
            inputs.ready({ histories: [history(5)], tapSlots: [] } as never),
        ).toBe(false);
        expect(
            inputs.ready({
                histories: [history(0), history(1)],
                tapSlots: [],
            } as never),
        ).toBe(true);

        // Tap 0 advances to head = 516 while tap 1 has 0 new samples (still at head = 4).
        // Advancing wall time must keep both streams capped to tap 1's end (4), not
        // racing ahead to tap 0's newer samples.
        const values = new Float32Array(512).fill(99);
        inputs.push([
            { head: 516, sampleRate: 48_000, samples: values, tap: 0 },
        ]);
        inputs.advance(20);
        const written: number[] = [];
        inputs.update({
            histories: [],
            setSlot: (_slot: number, value: number) => written.push(value),
            tapSlots: [
                { slot: 0, tap: 0 },
                { slot: 1, tap: 1 },
            ],
        } as never);
        // Both taps still read at position <= 3 (value 4), never tap 0's 99.
        expect(written[0]).toBeLessThanOrEqual(4);
        expect(written[1]).toBeLessThanOrEqual(4);
    });
});
