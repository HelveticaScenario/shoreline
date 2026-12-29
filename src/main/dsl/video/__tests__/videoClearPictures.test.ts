import type { VideoLevels } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LEVELS } from '../../../../shared/video/__tests__/stripState';
import { VIDEO_BLENDS } from '../../../../shared/video/videoMix';
import { PaintBench, type Pixels } from './gpuPaint';
import { mixReference, type Rgba } from './mixReference';

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
    // Long enough for a level to reach its new value within two frames.
    bench.frameSeconds = 1;
});
afterEach(() => bench.painter.destroy());

const BACK = [0.2, 0.4, 0.8, 1];
/** Picture 1 as `lines` draw it, over a plain color. */
const over = (lines: string) =>
    `back: $v.solid(0.2, 0.4, 0.8)\n${lines}\nshow: $v.src(1)`;

const near = (color: readonly number[], digits = 2) =>
    color.map((v) => expect.closeTo(v, digits));

/** The middle of the next frame. */
const middle = async () => (await bench.paint())(4, 4);

/** The middle, once `frames` more have been drawn. */
async function after(frames: number) {
    for (let k = 1; k < frames; k++) await bench.paint();
    return middle();
}

/** {@link BACK} under a color that is scaled by its alpha. */
const seen = ([r, g, b, a]: readonly number[]) =>
    near([...[r, g, b].map((v, k) => v + BACK[k] * (1 - a)), 1]);

/** Has picture 1 hold `color`, whose alpha it is not scaled by. */
async function hold(color: string) {
    await bench.play(over(`loop$1: $v.solid(${color})`));
    await bench.paint();
}

describe('a picture that is partly transparent', () => {
    it('shows as the screen shows its tracks, over what is under it', async () => {
        const half = `$v.solid(1, 0.5, 0, 0.5)`;
        await bench.play(over(`half$1: ${half}`));
        await middle();
        const read = await middle();
        await bench.play(`back: $v.solid(0.2, 0.4, 0.8)\nhalf: ${half}`);
        expect(read).toEqual(near(await middle()));
    });

    it.each([
        // The light of the picture is 0.5, 0.25, 0 and its alpha 0.5.
        ['$v.src(1).add($v.solid(0, 0, 0.5, 0.5))', [0.5, 0.25, 0.5, 1]],
        ['$v.src(1).add($v.solid(0, 0, 0.5))', [0.5, 0.25, 0.5, 1]],
        ['$v.solid(0, 0, 0.5).add($v.src(1))', [0.5, 0.25, 0.5, 1]],
        ['$v.src(1).add($v.src(1))', [1, 0.5, 0, 1]],
        ['$v.src(1).mult(0.5)', [0.25, 0.125, 0, 0.25]],
        ['$v.solid(0.5, 0.5, 0.5).mult($v.src(1))', [0.25, 0.125, 0, 0.25]],
        ['$v.src(1).mix($v.solid(0, 0, 1), 0.5)', [0.25, 0.125, 0.5, 0.75]],
        ['$v.src(1).mix($v.solid(0, 0, 0, 0), 0.5)', [0.25, 0.125, 0, 0.25]],
        ['$v.src(1).layer($v.solid(0, 0, 1, 0.5))', [0.25, 0.125, 0.5, 0.75]],
        ['$v.solid(0, 0, 1).layer($v.src(1))', [0.5, 0.25, 0.5, 1]],
        ['$v.solid(0, 0, 1, 0.5).layer($v.src(1))', [0.5, 0.25, 0.25, 0.75]],
        ['$v.src(1).mask($v.solid(0.5, 0.5, 0.5))', [0.25, 0.125, 0, 0.25]],
        [
            '$v.src(1).mask($v.solid(0.5, 0.5, 0.5), { keepColor: true })',
            [0.25, 0.125, 0, 0.25],
        ],
        ['$v.src(1).color(1, 1, 1, 0.5)', [0.25, 0.125, 0, 0.25]],
        ['$v.src(1).mult($v.solid(1, 1, 1, 0.5))', [0.25, 0.125, 0, 0.25]],
        ['$v.src(1).min($v.solid(1, 1, 1, 0.25))', [0.25, 0.125, 0, 0.25]],
        ['$v.src(1).max($v.solid(0, 0.4, 0, 0))', [0.5, 0.4, 0, 0.5]],
        ['$v.src(1).diff($v.solid(1, 1, 1))', [0.5, 0.75, 1, 1]],
        ['$v.src(1).swiz("bgr")', [0, 0.25, 0.5, 0.5]],
        ['$v.src(1).a', [0.5, 0.5, 0.5, 1]],
        ['$v.src(1).blur(0.1)', [0.5, 0.25, 0, 0.5]],
        ['$v.src(1).frameDelay(1)', [0.5, 0.25, 0, 0.5]],
        ['$v.src(1).modulate($v.src(1), 0.1)', [0.5, 0.25, 0, 0.5]],
        // What only moves another picture leaves its color as it is.
        ['$v.solid(0.6, 0.2, 0, 0.5).modulate($v.src(1))', [0.3, 0.1, 0, 0.5]],
    ])('goes into what a track makes of it: %s', async (value, want) => {
        await bench.play(
            `back: $v.solid(0.2, 0.4, 0.8)\nhalf$1: $v.solid(1, 0.5, 0, 0.5)\nshow: ${value}`,
        );
        expect(await after(4)).toEqual(seen(want));
    });

    it.each([
        'invert()',
        'contrast(1.5)',
        'brightness(0.2)',
        'range(0.2, 1)',
        'procAmp(1, 0.1)',
        'posterize(4)',
        'wrap(3)',
        'fold(3)',
        'colorama(0.1)',
        'comparator(0.3)',
        'thresh(0.2, 0.1)',
        'luma(0.2, 0.1, { keepColor: true })',
        'color(-1, 1, 1)',
        'shift(0.2)',
        'hue(0.3)',
        'saturate(0.4)',
        'swiz("bga")',
    ])('has its color changed as one that no alpha scales: %s', async (op) => {
        const color = '$v.solid(0.4, 0.2, 0.1, 0.5)';
        await bench.play(`back: $v.solid(0.2, 0.4, 0.8)\nshow: ${color}.${op}`);
        const plain = await middle();
        await bench.play(
            `back: $v.solid(0.2, 0.4, 0.8)\nhalf$1: ${color}\nshow: $v.src(1).${op}`,
        );
        await middle();
        expect(await middle()).toEqual(near(plain));
    });

    it('keeps its transparency in a preview, through a frame delay as well', async () => {
        await bench.play(`
half$1: $v.solid(1, 0.5, 0, 0.5)
const now = $v.src(1).preview()
const old = $v.src(1).frameDelay(2).preview()
back: $v.solid(0, 0, 0)`);
        for (let k = 0; k < 5; k++) await middle();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(6));
        for (const { frame } of bench.previews.slice(-2)) {
            const pixel = [...frame.data.subarray(0, 4)].map((v) => v / 255);
            expect(pixel).toEqual(near([1, 0.5, 0, 0.5]));
        }
    });

    it('goes through the main function', async () => {
        await bench.play(
            `${over(`half$1: $v.solid(1, 0.5, 0, 0.5)`)}\n$v.setEndOfChainCb((mix) => mix.layer($v.src(1)))`,
        );
        await middle();
        const once = [0.6, 0.45, 0.4];
        expect(await middle()).toEqual(
            near([0.5 + once[0] / 2, 0.25 + once[1] / 2, once[2] / 2, 1]),
        );
    });
});

describe('the mix inside a numbered picture', () => {
    const TRACKS = [
        { color: [0.7, 0.3, 0.5, 1], blend: 'normal', opacity: 1 },
        { color: [0.9, 0.2, 0.6, 0.8], blend: 'normal', opacity: 0.6 },
    ] as const;

    /** `tracks` in picture `number`, the lowest first. */
    const lines = (
        tracks: readonly {
            blend: string;
            color: readonly number[];
            opacity: number;
        }[],
        number: number,
    ) =>
        tracks
            .map(
                ({ blend, color, opacity }, k) =>
                    `t${k}$${number}: $v.solid(${color.join(', ')}).track({ blend: '${blend}', opacity: ${opacity} })`,
            )
            .join('\n');

    it.each(VIDEO_BLENDS)(
        'is as on the screen where a track fills it: %s',
        async (blend) => {
            const tracks = [TRACKS[0], { ...TRACKS[1], blend }];
            await bench.play(lines(tracks, 0));
            const screen = await middle();
            await bench.play(over(lines(tracks, 1)));
            await middle();
            expect(await middle()).toEqual(near(screen));
        },
    );

    it.each(VIDEO_BLENDS)(
        'blends as far as there is something under a track: %s',
        async (blend) => {
            const tracks = [
                { ...TRACKS[0], blend, opacity: 0.4 },
                { ...TRACKS[1], blend },
                { ...TRACKS[0], blend, opacity: 0.3 },
            ];
            await bench.play(over(lines(tracks, 1)));
            await middle();
            const want = mixReference(
                tracks.map(({ color, opacity }) => ({
                    blend,
                    levels: { ...DEFAULT_LEVELS, opacity },
                    picture: () => color as Rgba,
                })),
                0,
                0,
                1,
                1,
                [0, 0, 0, 0],
            );
            expect(await middle()).toEqual(seen(want));
        },
    );
});

describe('a loop through a picture that is partly transparent', () => {
    it.each([
        '.mult(0.9)',
        '.mult($v.solid(0.9, 0.9, 0.9))',
        '.color(0.95, 0.9, 0.9)',
        '.brightness(-0.05)',
        '.range(0, 0.9)',
        '.procAmp(0.9)',
        '.scanlines(1, 0.4).mult(0.95)',
        '.vignette(0.5, 0).mult(0.95)',
        '.min($v.src(1).mult(0.9))',
        '.frameDelay(2).mult(0.8)',
        '.mix($v.solid(0, 0, 0, 0), 0.1)',
    ])('fades away as it darkens, black too: %s', async (darker) => {
        for (const color of [
            '1, 1, 1',
            '0, 0, 0.6',
            '0, 0, 0',
            '1, 0, 0, 0.3',
        ]) {
            await hold(color);
            await bench.play(over(`loop$1: $v.src(1)${darker}`));
            expect(await after(150), color).toEqual(near(BACK));
        }
    });

    it('fades away through the names of tracks as well', async () => {
        for (const color of ['1, 1, 1', '0, 0, 0']) {
            await hold(color);
            await bench.play(
                over(
                    'loop$1: older.mult(0.9)\nolder$3: old.scale(1.01)\nold$2: $v.src(1)',
                ),
            );
            expect(await after(150), color).toEqual(near(BACK));
        }
    });

    it('never glows as its alpha alone goes down', async () => {
        for (const darker of [
            '.color(1, 1, 1, 0.9)',
            '.mask(0.9, { keepColor: true })',
            '.mult($v.solid(1, 1, 1, 0.9))',
        ]) {
            await hold('0.6, 0.3, 0.1');
            await bench.play(over(`loop$1: $v.src(1)${darker}`));
            await middle();
            for (const cover of [0.9, 0.81, 0.729]) {
                expect(await middle(), darker).toEqual(
                    seen([0.6 * cover, 0.3 * cover, 0.1 * cover, cover]),
                );
            }
        }
    });

    it('fades its cover as evenly as its light', async () => {
        for (const [color, light] of [
            ['1, 1, 1', 1],
            ['0.3, 0.3, 0.3', 0.3],
            ['0, 0, 0', 0],
        ] as const) {
            await hold(color);
            await bench.play(over(`loop$1: $v.src(1).mult(0.5)`));
            await middle();
            for (const cover of [0.5, 0.25, 0.125]) {
                const lit = light * cover;
                expect(await middle()).toEqual(seen([lit, lit, lit, cover]));
            }
        }
    });

    it.each([
        '.hue(0.3)',
        '.saturate(0.5)',
        '.procAmp(1, 0, 0)',
        '.contrast(1.2)',
    ])(
        'covers as much as before when only its color changes: %s',
        async (change) => {
            await hold('0.1, 0.2, 0.9');
            await bench.play(`loop$1: $v.src(1)${change}\nshow: $v.src(1).a`);
            expect(await after(4)).toEqual([1, 1, 1, 1]);
        },
    );

    it('keeps covering while one of its channels keeps its light', async () => {
        await hold('1, 1, 1');
        await bench.play(over(`loop$1: $v.src(1).color(1, 0.8, 0.8)`));
        expect(await after(60)).toEqual(near([1, 0, 0, 1]));
    });

    it('dims light that is brighter than its alpha, and keeps its hue', async () => {
        await bench.play(
            over(`loop$1: $v.src(1).mult(0).add($v.solid(1, 0.5, 0, 0.4))`),
        );
        expect(await after(3)).toEqual(seen([0.4, 0.2, 0, 0.4]));
    });

    it('gives no light where it has no alpha', async () => {
        await bench.play(
            `hidden$1: $v.solid(1, 0, 0, 0)\nshow: $v.src(1).add($v.solid(0, 0, 0))`,
        );
        await middle();
        expect(await middle()).toEqual([0, 0, 0, 1]);

        // Neither does the light a picture has once it is keyed out.
        await hold('1, 0, 0');
        await bench.play(
            `loop$1: $v.src(1).mask(0, { keepColor: true })\nshow: $v.src(1).add($v.solid(0, 0, 0))`,
        );
        await after(2);
        expect(await middle()).toEqual([0, 0, 0, 1]);
    });

    it('weakens by its fader, all the way down', async () => {
        const levels = (opacity: number): VideoLevels => ({
            ...DEFAULT_LEVELS,
            opacity,
        });
        await bench.play(
            over(
                `loop$1: $v.src(1).mult(0.9).add($v.solid(0.1, 0.1, 0.1, 0.1))`,
            ),
        );
        let last = 1.01;
        for (const opacity of [1, 0.8, 0.5, 0.2, 0.05, 0.01, 0]) {
            bench.strips = bench.strips.map((strip) =>
                strip.key === 'loop'
                    ? { ...strip, levels: levels(opacity) }
                    : strip,
            );
            const [r, g, b] = await after(80);
            // What the loop settles at, of light and cover alike.
            const level = (0.1 * opacity) / (1 - 0.9 * opacity);
            expect([r, g, b, 1], `at ${opacity}`).toEqual(
                seen([level, level, level, level]),
            );
            expect(level).toBeLessThan(last);
            last = level;
        }
    });
});

describe('the edge of a shape in a loop', () => {
    it('gets no darker as the shape is laid there again and again', async () => {
        const shape = `$v.solid(0.9, 0.9, 0.9).mask($v.shape(0.2, 0.2)`;
        for (const loop of [')', ', { keepColor: true })'].flatMap((end) => [
            `loop$1: $v.src(1).mult(0.95)\ndot$1: ${shape}${end}`,
            `loop$1: $v.src(1).mult(0.95).layer(${shape}${end})`,
        ])) {
            await bench.play(
                `back: $v.solid(0.6, 0.6, 0.6)\n${loop}\nshow: $v.src(1)`,
            );
            let pixels = await bench.paint(48, 27);
            for (let k = 0; k < 200; k++) pixels = await bench.paint(48, 27);
            const [least, most] = range(pixels, 48, 27);
            expect(least, loop).toBeGreaterThan(0.594);
            expect(most, loop).toEqual(expect.closeTo(0.9, 2));
        }
    });

    const GRAY = 0.6;
    /** The least and the most light of a frame. */
    const range = (pixels: Pixels, width: number, height: number) => {
        const lights = Array.from(
            { length: width * height },
            (_, k) => pixels(k % width, Math.floor(k / width))[0],
        );
        return [Math.min(...lights), Math.max(...lights)];
    };

    it.each(['clamp', 'repeat', 'mirror'])(
        'turns neither darker nor brighter than what it lies between, with %s',
        async (edge) => {
            const show = (loop: string) =>
                `back: $v.solid(${GRAY}, ${GRAY}, ${GRAY})\n${loop}\nshow: $v.src(1)`;
            for (const [color, move] of [
                [0.9, 'scale(1.004).rotate(0.003)'],
                [0.9, 'scale(0.998).scroll(0.0015, 0.001)'],
                [0.3, 'scale(1.004).rotate(0.003)'],
                [0.3, 'scale(0.998).scroll(0.0015, 0.001)'],
            ] as const) {
                await bench.play(
                    show(
                        `dot$1: $v.solid(${color}, ${color}, ${color}, $v.shape(0.2, 0.05))`,
                    ),
                );
                await bench.paint(48, 27);
                await bench.play(
                    show(`dot$1: $v.src(1, { edge: '${edge}' }).${move}`),
                );
                const [low, high] = [GRAY, color].sort((a, b) => a - b);
                for (const frames of [1, 60, 240]) {
                    let pixels = await bench.paint(48, 27);
                    for (let k = 1; k < frames; k++) {
                        pixels = await bench.paint(48, 27);
                    }
                    const [least, most] = range(pixels, 48, 27);
                    expect(least, `${move} ${frames}`).toBeGreaterThan(
                        low - 0.006,
                    );
                    expect(most, `${move} ${frames}`).toBeLessThan(
                        high + 0.006,
                    );
                    expect(most - least, `${move} ${frames}`).toBeGreaterThan(
                        0.1,
                    );
                }
            }
        },
    );
});
