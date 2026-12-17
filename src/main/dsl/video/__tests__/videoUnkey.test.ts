import { describe, expect, it } from 'vitest';
import {
    CAPTURE_KEY_RGB,
    capturePatchCenter,
} from '../../../../shared/video/captureKey';
import { exec } from './videoExec';
import { callWgsl } from './wgslEval';

type Rgb = [number, number, number];

const wgsl = exec(`$v.osc(4).layer($v.camera().unkey()).out();`).video!.wgsl;

const KEY = [...CAPTURE_KEY_RGB] as Rgb;
/** Modular Dark's background, the backing behind each line. */
const BACKING: Rgb = [10 / 255, 10 / 255, 10 / 255];
const TEXT: Rgb = [0.8, 0.8, 0.8];

/** `top` over `bottom` at `alpha`, as the canvas blends. */
const over = (top: Rgb, bottom: Rgb, alpha: number): Rgb =>
    top.map((t, i) => t * alpha + bottom[i] * (1 - alpha)) as Rgb;

/** What a capture card that applies `levels` to each channel delivers. */
const capture = (levels: (x: number) => number) => (c: Rgb) => [
    ...c.map(levels),
    1,
];

/** Full range video passed through unchanged. */
const clean = (x: number) => x;
/** Limited range video read as full range. */
const limited = (x: number) => (16 + x * 219) / 255;
/** A capture that bends the levels between black and white. */
const bent = (x: number) => (16 + 219 * x ** 1.2) / 255;

/**
 * The code layer `unkey` recovers from `pixel` at the middle of the frame,
 * sent through a capture with `levels` while the code shows at `opacity`.
 */
function unkeyed(
    pixel: Rgb,
    levels: (x: number) => number,
    opacity = 1,
    uv: [number, number] = [0.5, 0.5],
): number[] {
    const card = capture(levels);
    return callWgsl(
        wgsl,
        'video_unkey',
        uv,
        card(over(pixel, KEY, opacity)),
        card(KEY),
        card(BACKING),
        card(over(BACKING, KEY, 0.5)),
        card(over(BACKING, KEY, opacity)),
    ) as number[];
}

const near = (actual: number[], expected: number[], digits = 3) =>
    expected.forEach((v, k) => expect(actual[k]).toBeCloseTo(v, digits));

describe('$v.unkey', () => {
    it('is a method of a signal as well as a function', () => {
        expect(exec(`$v.camera().unkey().out();`).video!.wgsl).toBe(
            exec(`$v.unkey($v.camera()).out();`).video!.wgsl,
        );
    });

    it('reads the strip at the centers of its patches', () => {
        const [x, y] = capturePatchCenter('half');
        expect(x).toBeCloseTo(2.5 / 64, 9);
        expect(y).toBeCloseTo(0.5 / 36, 9);
        expect(wgsl).toContain(`vec2f(${x.toFixed(6)}, ${y.toFixed(6)})`);
    });

    for (const [name, levels] of [
        ['full range', clean],
        ['limited range', limited],
    ] as const) {
        it(`recovers the backing at its opacity from ${name} video`, () => {
            for (const backing of [0, 0.3, 0.6, 1]) {
                const out = unkeyed(over(BACKING, KEY, backing), levels);
                near(out, [...BACKING.map(levels), backing]);
            }
        });

        it(`keeps text opaque and the key transparent in ${name} video`, () => {
            near(unkeyed(TEXT, levels), [...TEXT.map(levels), 1]);
            expect(unkeyed(KEY, levels)[3]).toBeCloseTo(0, 5);
        });

        it(`fades the code by its opacity in ${name} video`, () => {
            near(unkeyed(over(BACKING, KEY, 0.6), levels, 0.5), [
                ...BACKING.map(levels),
                0.3,
            ]);
            near(unkeyed(TEXT, levels, 0.5), [...TEXT.map(levels), 0.5]);
            expect(unkeyed(TEXT, levels, 0)[3]).toBe(0);
        });
    }

    it('straightens a capture that bends the levels', () => {
        for (const backing of [0.3, 0.6]) {
            const out = unkeyed(over(BACKING, KEY, backing), bent);
            expect(out[3]).toBeCloseTo(backing, 1);
        }
    });

    it('takes the cursor line highlight as backing, not text', () => {
        const highlight: Rgb = [17 / 255, 17 / 255, 17 / 255];
        const pixel = over(highlight, over(BACKING, KEY, 0.6), 0.6);
        near(unkeyed(pixel, clean), [...BACKING, 1 - 0.4 * 0.4], 1);
    });

    it('leaves the strip itself transparent', () => {
        const [x, y] = capturePatchCenter('backing');
        expect(unkeyed(BACKING, clean, 1, [x, y])[3]).toBe(0);
        expect(unkeyed(BACKING, clean, 1, [0.07, y])[3]).toBeCloseTo(1, 5);
    });
});
