import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIDEO_BLENDS } from '../../../../shared/video/videoMix';
import { regionAverage } from '../../../../renderer/video/cvSample';
import { PaintBench } from './gpuPaint';
import { blendReference } from './mixReference';
import { exec } from './videoExec';

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
    // Long enough for a level to reach its new value within a frame.
    bench.frameSeconds = 1;
});
afterEach(() => bench.painter.destroy());

type Rgb = readonly number[];
const BACK: Rgb = [0.2, 0.4, 0.8];
const INK: Rgb = [0.8, 0.5, 0.2];
const solid = (color: readonly number[]) => `$v.solid(${color.join(', ')})`;
const gray = (level: number) => solid([level, level, level]);
/** `over` laid on `under`, covering it by `cover`. */
const lay = (under: Rgb, over: Rgb, cover: number): Rgb =>
    under.map((v, k) => v * (1 - cover) + over[k] * cover);
const near = (color: Rgb) =>
    [...color.slice(0, 3), 1].map((v) => expect.closeTo(v, 2));
const CUT = `${solid(INK)}.mask(${gray(0.5)})`;

/** The middle of `show` over {@link BACK}, once what it reads of other frames is there. */
async function seen(show: string, before = ''): Promise<number[]> {
    await bench.play(`back: ${solid(BACK)}\n${before}\nshow: ${show}`);
    for (let k = 0; k < 3; k++) await bench.paint();
    return (await bench.paint())(4, 4);
}

/** Every way to lay `value` over {@link BACK}. */
const laid = async (value: string) => [
    await seen(value),
    await seen(`${solid(BACK)}.layer(${value})`),
    await seen('cut', `cut$2: ${value}`),
    await seen('$v.src(2)', `cut$2: ${value}`),
];

describe('the soft edge of a masked picture', () => {
    it.each([
        ['a color', solid(INK), INK],
        ['black', gray(0), [0, 0, 0]],
        ['white', gray(1), [1, 1, 1]],
        // A sum has an alpha of 2, and covers no more than an opaque picture.
        ['a sum', '$v.solid(0.4, 0.2, 0.1).add($v.solid(0.4, 0.3, 0.1))', INK],
        ['a glow', '$v.solid(0.4, 0.25, 0.1).bloom(0.02)', INK],
        ['a color out of range', '$v.solid(1.6, 0.5, -1)', [1, 0.5, 0]],
        ['two masks', `${solid(INK)}.mask(1).mask(1)`, INK],
    ])('blends into what is under it: %s', async (_name, picture, color) => {
        for (const level of [0, 0.2, 0.5, 0.8, 1]) {
            const want = near(lay(BACK, color, level));
            for (const shown of await laid(`${picture}.mask(${gray(level)})`)) {
                expect(shown, `${level}`).toEqual(want);
            }
        }
    });

    it.each([
        [`${gray(0.4)}.luma(0.4, 0.1)`, [0.4, 0.4, 0.4], 0.5],
        [`${gray(0.4)}.luma(0.4, 0.1, { invert: true })`, [0.4, 0.4, 0.4], 0.5],
        ['$v.solid(0.2, 0.2, 0.2).add(0.2).luma(0.4)', [0.4, 0.4, 0.4], 0.5],
        // The key goes by the color, not by how much of it shows.
        [`${CUT}.luma(0.4, 0.05)`, INK, 0.5],
        [`${CUT}.mask(${gray(0.8)})`, INK, 0.4],
        [`${CUT}.mask(${gray(0.8)}, { keepColor: true })`, INK, 0.4],
        [`${solid([...INK, 0.5])}.mask(${gray(0.8)})`, INK, 0.4],
        [`${CUT}.add($v.solid(0, 0, 0, 0))`, INK, 0.5],
        [`${CUT}.add(${CUT}).mask(${gray(0.4)})`, INK, 0.4],
        [`${solid(INK)}.mix(${solid(INK)}.mask(0), 0.5)`, INK, 0.5],
        [`${CUT}.layer(${CUT})`, INK, 0.75],
        [`${CUT}.blur(0.05).mult(0.5)`, INK.map((v) => v / 2), 0.5],
    ])('covers by its key and its masks: %s', async (value, color, cover) => {
        for (const shown of await laid(value)) {
            expect(shown).toEqual(near(lay(BACK, color, cover)));
        }
    });

    it.each([
        '.mult(0)',
        '.mult(0.5)',
        '.mult(2)',
        '.brightness(-0.3)',
        '.contrast(1.5)',
        '.invert()',
        '.range(0.2, 0.9)',
        '.procAmp(1.2, -0.1)',
        '.posterize(4)',
        '.comparator(0.3, 0, { invert: true })',
        '.thresh(0.3)',
        '.color(-1, 1, 1)',
        '.hue(0.3)',
        '.scanlines(1, 0.5)',
        '.vignette(0.5, 0)',
        '.min(0.4)',
        '.swiz("bgr")',
        '.blur(0.05)',
        '.modulate($v.solid(0.1, 0.1, 0.1))',
        '.contrast(1.5).frameDelay(1)',
        '.invert().hue(0.1).mult(0.5)',
    ])('shows the color made of it, and still covers: %s', async (op) => {
        const whole = await seen(`${solid(INK)}${op}`);
        const want = near(lay(BACK, whole.slice(0, 3), 0.5));
        expect(await seen(CUT + op)).toEqual(want);
        expect(await seen(`${solid(BACK)}.layer(${CUT}${op})`)).toEqual(want);
    });

    it('covers less as it darkens only where a numbered picture is drawn with it', async () => {
        const cut = `cut$2: ${gray(1)}.mask(${gray(0.5)})`;
        for (const [value, color, cover] of [
            ['cut.mult(0.5)', 0.5, 0.5],
            ['$v.src(2).mult(0.5)', 1, 0.25],
            ['$v.src(2).mult(cut)', 1, 0.25],
            // The cover goes by the light the numbered picture loses, here all but 0.2.
            [`${gray(0.2)}.mask(${gray(0.5)}).mult($v.src(2))`, 1, 0.05],
        ] as const) {
            expect(await seen(value, cut), value).toEqual(
                near(lay(BACK, [color, color, color], cover)),
            );
        }
        // Both forms are in one shader, under names of their own.
        const pic = `pic$2: ${gray(1)}`;
        expect(
            await seen(
                `${gray(1)}.mask(${gray(0.5)}).mult(0.5).layer($v.src(2).mult(0.5).mask(0.5))`,
                pic,
            ),
        ).toEqual(near(lay(lay(BACK, [0.5, 0.5, 0.5], 0.5), [1, 1, 1], 0.25)));
    });

    it('lies on a white picture as white however little it glows', async () => {
        for (const mask of ['$v.ramp()', '$v.ramp().comparator(0.5)']) {
            for (const amount of ['0.3', '$v.time.add(0.5).r', '1']) {
                await bench.play(
                    `back: ${gray(1)}\nshow: ${gray(1)}.mask(${mask}).bloom(0.3, ${amount})`,
                );
                await bench.paint();
                const pixel = await bench.paint();
                for (let x = 0; x < 8; x++) {
                    expect(pixel(x, 4), amount).toEqual(near([1, 1, 1]));
                }
            }
        }
    });

    it('has no speckles where a flat color is cut into steps', async () => {
        for (const op of ['wrap(1)', 'wrap(2)', 'posterize(4, 1)']) {
            // The numbered picture takes the same steps in a form of its own.
            await bench.play(
                `pic$2: ${gray(0)}\nback: ${gray(0.5)}\nshow: ${gray(1)}.mask($v.ramp()).${op}.layer($v.src(2).${op}.mask(0))`,
            );
            const pixel = await bench.paint(400, 1);
            for (let x = 1; x < 400; x++) {
                const step = pixel(x, 0)[0] - pixel(x - 1, 0)[0];
                expect(Math.abs(step), `${op} at ${x}`).toBeLessThan(0.02);
            }
        }
    });

    it.each(VIDEO_BLENDS)('blends as far as it covers: %s', async (blend) => {
        const mixed = BACK.map((b, k) =>
            Math.min(1, blendReference(blend, b, INK[k])),
        );
        expect(
            await seen(`${CUT}.track({ blend: '${blend}', opacity: 0.6 })`),
        ).toEqual(near(lay(BACK, mixed, 0.3)));
    });

    it('gives its light through the name of a track that is faded', async () => {
        const cut = `cut: ${CUT}.track({ opacity: 0.5 })`;
        bench.hidden.add('cut');
        for (const [show, want] of [
            ['cut', lay(BACK, INK, 0.25)],
            [`${solid(BACK)}.layer(cut)`, lay(BACK, INK, 0.25)],
            [`${solid(BACK)}.add(cut)`, BACK.map((v, k) => v + INK[k] / 4)],
        ] as const) {
            expect(await seen(show, cut), show).toEqual(
                near(want.map((v) => Math.min(1, v))),
            );
        }
    });

    it('goes over black, and through the main function', async () => {
        const half = near(INK.map((v) => v / 2));
        await bench.play(`only: ${CUT}`);
        expect((await bench.paint())(4, 4)).toEqual(half);
        await bench.play(
            `back: ${solid(INK)}\n$v.setEndOfChainCb((mix) => mix.mask(${gray(0.5)}))`,
        );
        expect((await bench.paint())(4, 4)).toEqual(half);
    });

    it('is transparent in a preview, and in $v.toCV as bright as over black', async () => {
        await bench.play(
            `const cut = ${gray(1)}.mask(${gray(0.5)}).preview()\nconst level = cut.toCV()\nback: ${gray(0)}`,
        );
        await bench.paint();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(2));
        for (const { drawnBy, frame } of bench.previews) {
            expect([...frame.data.subarray(0, 4)].map((v) => v / 255)).toEqual(
                [1, 1, 1, 0.5].map((v) => expect.closeTo(v, 2)),
            );
            const { cv } = drawnBy.previews[frame.index];
            if (cv) expect(regionAverage(frame, cv)).toBeCloseTo(0.5, 2);
        }
    });
});

describe('what is read of a masked picture', () => {
    const UNDER = [0.1, 0.05, 0];
    const LIT = INK.map((v) => v / 2);

    it.each([
        [`${solid(UNDER)}.add(CUT)`, UNDER.map((v, k) => v + LIT[k])],
        [`CUT.add(${solid(UNDER)})`, UNDER.map((v, k) => v + LIT[k])],
        [`CUT.max($v.solid(0, 0.3, 0))`, [0.4, 0.3, 0.1]],
        [`$v.solid(CUT.r, CUT.g, CUT.a)`, [0.4, 0.25, 0.5]],
        [`$v.solid($v.add(CUT, 0).r, 0, 0)`, [0.4, 0, 0]],
    ])('is its light: %s', async (value, want) => {
        for (const cut of ['cut', CUT, `${CUT}.frameDelay(1)`]) {
            const shown = await seen(
                value.replaceAll('CUT', cut),
                `cut$2: ${CUT}`,
            );
            expect(shown, cut).toEqual(near(want));
        }
    });

    it('is nothing where the mask is black, whatever is made of it', async () => {
        for (const op of ['', '.invert()', '.brightness(1)', '.blur(0.05)']) {
            const cut = `${solid(INK)}.mask(0)${op}`;
            expect(await seen(cut), op).toEqual(near(BACK));
            expect(await seen(`${solid(UNDER)}.add(${cut})`), op).toEqual(
                near(UNDER),
            );
        }
    });

    it('lets a half-transparent color show as it does alone where the mask is black', async () => {
        const half = '$v.solid(0.4, 0.3, 0.1, 0.5)';
        const alone = near(await seen(half));
        const cut = `${solid(INK)}.mask(0)`;
        for (const value of [
            ...['add', 'max', 'diff'].map((op) => `${half}.${op}(${cut})`),
            `${cut}.mix(${half}, 1)`,
            `${cut}.blend(${half}, 1)`,
            `$v.key(${half}, ${cut}, 1)`,
            `${cut}.add(${half}.mask(1, { keepColor: true }))`,
        ]) {
            expect(await seen(value), value).toEqual(alone);
        }
    });

    it('is what it was without the mask where the mask is white', async () => {
        const other = '$v.solid(0.1, 0.3, 0.6)';
        for (const op of [
            `.add(${other})`,
            `.diff(${other})`,
            `.mix(${other}, 0.3)`,
            `.blend(${other}, 1.5)`,
            `.key(${other}, 0.3)`,
            '.layer($v.solid(0.1, 0.3, 0.6, 0.5))',
            '.mult(2).mult(0.5)',
            // The green of the picture is right at the threshold.
            '.comparator(0.5)',
            '.shift(0, 0, 0, 0.5)',
        ]) {
            const plain = await seen(`${solid(INK)}${op}`);
            const cut = `${solid(INK)}.mask(1)${op}`;
            expect(await seen(cut), op).toEqual(near(plain));
        }
        // A color out of range stays so where a top covers all.
        const top = `${solid(INK)}.mult(2).mask(1)`;
        expect(await seen(`${solid(BACK)}.layer(${top}).mult(0.5)`)).toEqual(
            near(INK),
        );
    });
});

it('is darker at its edge again once it is multiplied by its alpha', async () => {
    const cut = `cut$2: ${CUT}`;
    const want = near(INK.map((v, k) => v * 0.25 + BACK[k] * 0.5));
    expect(await seen('cut.mult(cut.a)', cut)).toEqual(want);
    expect(await seen(`${solid(BACK)}.layer(cut.mult(cut.a))`, cut)).toEqual(
        want,
    );
});

it.each([
    '$v.osc().mask($v.shape(), { keepColor: true }).luma(0.5, 0.1, { keepColor: true })',
    '$v.osc().layer($v.src(1))',
])('is not clipped with keepColor or in a numbered picture: %s', (value) => {
    const { tracks } = exec(`show: ${value}\npic$1: $v.osc()`).video!;
    expect(tracks[0].pass.wgsl).not.toContain('video_clip');
    if (!value.includes('src')) {
        expect(tracks[0].pass.wgsl).not.toContain('scale');
    }
});
