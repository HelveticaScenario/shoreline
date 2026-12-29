import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';
import { callWgsl, shade } from './wgslEval';

const wgslOf = (source: string) => exec(source).video!.tracks[0].pass.wgsl;
const near = (actual: unknown, expected: number[]) =>
    (actual as number[]).forEach((v, k) =>
        expect(v).toBeCloseTo(expected[k], 5),
    );
/** The color `source` sends to the output at the center of the frame. */
const centerOf = (source: string) => shade(wgslOf(source), [0.5, 0.5]);

describe('$v alpha and compositing', () => {
    it('stores a picture clipped and scaled by its alpha', () => {
        const wgsl = wgslOf(`v: $v.solid(1, 0, 0, 0.5);`);
        expect(shade(wgsl, [0.5, 0.5])).toEqual([1, 0, 0, 0.5]);
        expect(callWgsl(wgsl, 'video_store', [1, 0, 0, 0.5])).toEqual([
            0.5, 0, 0, 0.5,
        ]);
        expect(callWgsl(wgsl, 'video_store', [2, -1, 0.5, 1.5])).toEqual([
            1, 0, 0.5, 1,
        ]);
    });

    it('gives solid an opaque alpha by default', () => {
        expect(centerOf(`v: $v.solid(1, 0, 0);`)).toEqual([1, 0, 0, 1]);
    });

    it('keeps the alpha of a picture through color adjustments', () => {
        const wgsl = wgslOf(`v: $v.image('/a.png').hue(0.2);`);
        near(
            callWgsl(wgsl, 'video_hue', [1, 0, 0, 0.4], 0.2),
            [0.8, 1, 0, 0.4],
        );
    });

    it('lays one signal over another by the alpha of the top one', () => {
        const chained = wgslOf(`v: $v.hsv(0.6).layer($v.image('/a.png'));`);
        const called = wgslOf(`v: $v.layer($v.hsv(0.6), $v.image('/a.png'));`);
        expect(chained).toBe(called);
        const layered = (top: number[]) =>
            callWgsl(called, 'video_layer', [0.2, 0.4, 0.6, 0.25], top);
        near(layered([1, 0, 0, 0.5]), [0.6, 0.2, 0.3, 0.75]);
        near(layered([1, 0, 0, 0]), [0.2, 0.4, 0.6, 0.25]);
        near(layered([1, 0, 0, 1]), [1, 0, 0, 1]);
    });

    it('masks a signal by the brightness of another, color and alpha alike', () => {
        const wgsl = wgslOf(`v: $v.osc(8).hsv().mask($v.shape(0.3));`);
        const masked = (m: number) =>
            callWgsl(
                wgsl,
                'video_mask_scale',
                [0.5, 0.5],
                [0.8, 0.4, 0.2, 1],
                m,
            );
        expect(masked(1)).toEqual([0.8, 0.4, 0.2, 1]);
        expect(masked(0)).toEqual([0, 0, 0, 0]);
        expect(masked(0.5)).toEqual([0.4, 0.2, 0.1, 0.5]);
        // It covers by its alpha, but no more than an opaque picture does.
        for (const [alpha, cover] of [
            [0.5, 0.5],
            [2, 1],
        ]) {
            expect(
                callWgsl(
                    wgsl,
                    'video_mask_scale',
                    [0.5, 0.5],
                    [1, 1, 1, alpha],
                    2,
                ),
            ).toEqual([cover, cover, cover, cover]);
        }
    });

    it('keys a signal by its own brightness, with an edge centered on the threshold', () => {
        const wgsl = wgslOf(`v: $v.noise().luma(0.4, 0.05);`);
        const keyed = (level: number) =>
            callWgsl(
                wgsl,
                'video_luma_above_scale',
                [0.5, 0.5],
                [level, level, level, 1],
                0.4,
                0.05,
            );
        near(keyed(0.8), [0.8, 0.8, 0.8, 1]);
        near(keyed(0.45), [0.45, 0.45, 0.45, 1]);
        near(keyed(0.35), [0, 0, 0, 0]);
        near(keyed(0.4), [0.2, 0.2, 0.2, 0.5]);
    });

    it('keeps the dark side with invert, mirroring the edge', () => {
        const wgsl = wgslOf(
            `v: $v.image('/a.png').luma(0.2, 0.1, { invert: true });`,
        );
        const keyed = (level: number, alpha = 1) =>
            callWgsl(
                wgsl,
                'video_luma_below_scale',
                [0.5, 0.5],
                [level, level, level, alpha],
                0.2,
                0.1,
            );
        const [r, , , a] = keyed(0.05, 0.5) as number[];
        expect(r).toBeCloseTo(0.025);
        expect(a).toBeCloseTo(0.5);
        expect((keyed(0.5) as number[])[3]).toBeCloseTo(0);
        near(keyed(0.25), [0.0390625, 0.0390625, 0.0390625, 0.15625]);
        expect((keyed(0.2) as number[])[3]).toBeCloseTo(0.5);
    });

    it('adds nothing of what a key or mask removes', () => {
        const wgsl = wgslOf(
            `v: $v.hsv(0.6).add($v.osc(8).luma(0.5, 0.1)).layer($v.hsv(0.1).mask($v.shape(0.2)));`,
        );
        const base = [0.2, 0.3, 0.9, 1];
        const keyedOut = callWgsl(
            wgsl,
            'video_luma_above_scale',
            [0.5, 0.5],
            [0.3, 0.3, 0.3, 1],
            0.5,
            0.1,
        );
        expect(callWgsl(wgsl, 'video_add', base, keyedOut)).toEqual(base);
        const maskedOut = callWgsl(
            wgsl,
            'video_mask_scale',
            [0.5, 0.5],
            [1, 0.5, 0, 1],
            0,
        );
        const laid = (...pictures: ReturnType<typeof callWgsl>[]) =>
            callWgsl(wgsl, 'video_layer_scaled', ...pictures);
        expect(laid(base, maskedOut)).toEqual(base);
        expect(
            laid(keyedOut, callWgsl(wgsl, 'video_scale', [1, 0.5, 0, 0.5])),
        ).toEqual([0.5, 0.25, 0, 0.5]);
    });

    it('scales only the alpha of a mask with keepColor', () => {
        const chained = wgslOf(
            `v: $v.osc(8).hsv().mask($v.shape(0.3), { keepColor: true });`,
        );
        const called = wgslOf(
            `v: $v.mask($v.osc(8).hsv(), $v.shape(0.3), { keepColor: true });`,
        );
        expect(chained).toBe(called);
        near(
            centerOf(
                `v: $v.solid(0.8, 0.4, 0.2).mask($v.solid(0.25, 0.25, 0.25), { keepColor: true });`,
            ),
            [0.8, 0.4, 0.2, 0.25],
        );

        const masked = (m: number) =>
            callWgsl(called, 'video_mask_keep_color', [0.8, 0.4, 0.2, 1], m);
        expect(masked(0)).toEqual([0.8, 0.4, 0.2, 0]);
        expect(masked(0.5)).toEqual([0.8, 0.4, 0.2, 0.5]);
    });

    it('scales only the alpha of a luma key with keepColor, on either side', () => {
        const above = wgslOf(
            `v: $v.noise().luma(0.4, 0.05, { keepColor: true });`,
        );
        near(
            centerOf(
                `v: $v.solid(0.4, 0.4, 0.4).luma(0.4, 0.05, { keepColor: true });`,
            ),
            [0.4, 0.4, 0.4, 0.5],
        );
        expect(
            callWgsl(
                above,
                'video_luma_key_keep_color',
                [0.3, 0.3, 0.3, 1],
                0.4,
                0.05,
            ),
        ).toEqual([0.3, 0.3, 0.3, 0]);

        const below = wgslOf(
            `v: $v.noise().luma(0.2, 0.1, { invert: true, keepColor: true });`,
        );
        expect(
            callWgsl(
                below,
                'video_luma_key_below_keep_color',
                [0.5, 0.5, 0.5, 1],
                0.2,
                0.1,
            ),
        ).toEqual([0.5, 0.5, 0.5, 0]);
    });

    it('reads the masked-out color of a keepColor mask as a number', () => {
        const wgsl = wgslOf(
            `v: $v.solid(1, 0, 0).hue($v.solid(0.8, 0.8, 0.8).mask(0, { keepColor: true }));`,
        );
        near(shade(wgsl, [0.5, 0.5]), [0.8, 0, 1, 1]);
        const maskedOut = callWgsl(
            wgsl,
            'video_mask_keep_color',
            [0.8, 0.8, 0.8, 1],
            0,
        );
        expect(callWgsl(wgsl, 'video_luma', maskedOut)).toBeCloseTo(0.8);
    });

    it('rejects a keepColor that is not true or false', () => {
        expect(() =>
            exec(`const v = $v.osc().mask(0.5, { keepColor: 1 });`),
        ).toThrow(/\$v\.mask: keepColor must be true or false/);
        expect(() =>
            exec(`const v = $v.noise().luma(0.5, 0.1, { keepColor: 'yes' });`),
        ).toThrow(/\$v\.luma: keepColor must be true or false/);
    });

    it('rejects an invert that is not true or false', () => {
        expect(() =>
            exec(`const v = $v.noise().luma(0.5, 0.1, { invert: 'yes' });`),
        ).toThrow(/\$v\.luma: invert must be true or false/);
    });

    it('stores the alpha in a frame delay', () => {
        const wgsl = wgslOf(`
            v: $v.solid(1, 0, 0, 0.1).frameDelay();
        `);
        expect(wgsl).toMatch(
            /return FragOut\(video_store\(v\d+\), clamp\(v\d+, vec4f\(0\.0\), vec4f\(1\.0\)\)\);/,
        );
    });
});
