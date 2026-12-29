/// <reference types="@webgpu/types" />
import type { VideoLevels } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LEVELS } from '../../../../shared/video/__tests__/stripState';
import type { CompiledVideoShader } from '../../../../shared/video/videoGraph';
import { VIDEO_BLENDS } from '../../../../shared/video/videoMix';
import { PaintBench } from './gpuPaint';
import { gpuDevice } from './gpuValidation';
import {
    blendReference,
    mixReference,
    type MixedTrack,
    type Picture,
    type Rgba,
} from './mixReference';
import { exec } from './videoExec';

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
});
afterEach(() => {
    bench.painter.destroy();
    vi.restoreAllMocks();
});

/** Plays `source` with the options its tracks have, after nothing else. */
async function play(source: string) {
    const { patch, video } = exec(source);
    bench.painter.show(null);
    await bench.show(video!, patch.mixer!.video!.strips);
}

/** Changes the options of a track that plays. */
function move(key: string, levels: VideoLevels) {
    bench.strips = bench.strips.map((strip) =>
        strip.key === key
            ? { ...strip, levels: { ...strip.levels, ...levels } }
            : strip,
    );
}

/** The middle of the next frame of `source`. */
async function shown(source: string): Promise<number[]> {
    await play(source);
    return (await bench.paint())(4, 4);
}

const RED = [1, 0, 0, 1];
const GREEN = [0, 1, 0, 1];
const BLUE = [0, 0, 1, 1];
const BLACK: Rgba = [0, 0, 0, 1];
const WHITE: Rgba = [1, 1, 1, 1];

/** Expects `seen` to be `want` within `error` per channel. */
function expectColor(
    seen: readonly number[],
    want: readonly number[],
    error: number,
    where: string,
) {
    const listed = (color: readonly number[]) =>
        color.map((v) => v.toFixed(3)).join(' ');
    want.forEach((v, k) =>
        expect(
            Math.abs(seen[k] - v),
            `${where}: ${listed(seen)} is not ${listed(want)}`,
        ).toBeLessThanOrEqual(error),
    );
}

/** A picture on the CPU, with the WGSL that gives the same color at the pixel `p`. */
interface Drawing {
    picture: Picture;
    wgsl: string;
}

/** Has `track` draw `drawing` in place of its own picture. */
function drawAs(
    { pass }: CompiledVideoShader['tracks'][number],
    { wgsl }: Drawing,
) {
    pass.wgsl = `
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = floor(position.xy);
    let color = ${wgsl};
    return vec4f(color.rgb * color.a, color.a);
}`;
}

/** Plays `tracks`, the lowest first, each drawn by its own WGSL, after nothing else. */
async function playDrawings(tracks: (MixedTrack & Drawing)[]) {
    const { video } = exec(
        tracks.map((_, k) => `t${k}: $v.solid(0, 0, 0)`).join('\n'),
    );
    tracks.forEach((drawing, k) => drawAs(video!.tracks[k], drawing));
    bench.painter.show(null);
    const program = await bench.show(
        video!,
        tracks.map(({ blend, levels }, k) => ({
            blend,
            key: `t${k}`,
            levels,
        })),
    );
    expect(program.errors).toEqual([]);
}

/** A track that shows `drawing` with `levels`. */
const track = (
    drawing: Drawing,
    { blend = 'normal', ...levels }: VideoLevels & Partial<MixedTrack> = {},
) => ({ ...drawing, blend, levels: { ...DEFAULT_LEVELS, ...levels } });

/** Expects every pixel of the next frame to be what the reference gives. */
async function expectReference(
    tracks: MixedTrack[],
    width: number,
    height: number,
    error: number,
) {
    const pixels = await bench.paint(width, height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            expectColor(
                pixels(x, y),
                mixReference(tracks, x, y, width, height),
                error,
                `pixel ${x}, ${y}`,
            );
        }
    }
}

/** Black and white texels in turn. */
const CHECKERBOARD: Drawing = {
    picture: (x, y) => ((x + y) % 2 === 0 ? [1, 1, 1, 1] : [0, 0, 0, 1]),
    wgsl: 'vec4f(vec3f(1.0 - (p.x + p.y) % 2.0), 1.0)',
};

/** Another color and alpha at every pixel, with no sharp edge. */
const CLOUD: Drawing = {
    picture: (x, y) => [
        0.5 + 0.4 * Math.sin(x * 0.25 + 1),
        0.5 + 0.4 * Math.sin(y * 0.3 + 2),
        0.5 + 0.4 * Math.sin((x + y) * 0.2),
        0.6 + 0.3 * Math.sin((x - y) * 0.2),
    ],
    wgsl: `vec4f(
        0.5 + 0.4 * sin(p.x * 0.25 + 1.0),
        0.5 + 0.4 * sin(p.y * 0.3 + 2.0),
        0.5 + 0.4 * sin((p.x + p.y) * 0.2),
        0.6 + 0.3 * sin((p.x - p.y) * 0.2),
    )`,
};

const solid = (...color: Rgba): Drawing => ({
    picture: () => color,
    wgsl: `vec4f(${color.join(', ')})`,
});

describe('the blend of a video track', () => {
    const STEPS = [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.8, 1];
    const SIZE = STEPS.length;
    const steps = STEPS.map((v) => v.toFixed(2)).join(', ');
    /** One of the steps in each column, in red. */
    const under: Drawing = {
        picture: (x) => [STEPS[x], 0, 0, 1],
        wgsl: `vec4f(array(${steps})[u32(p.x)], 0.0, 0.0, 1.0)`,
    };
    /** One of the steps in each row, in red. */
    const over: Drawing = {
        picture: (_x, y) => [STEPS[y], 0, 0, 1],
        wgsl: `vec4f(array(${steps})[u32(p.y)], 0.0, 0.0, 1.0)`,
    };

    it.each(VIDEO_BLENDS)(
        'gives its color, from black to white: %s',
        async (blend) => {
            await playDrawings([track(under), track(over, { blend })]);
            const pixels = await bench.paint(SIZE);
            STEPS.forEach((b, x) =>
                STEPS.forEach((s, y) => {
                    const want = Math.min(1, blendReference(blend, b, s));
                    expectColor(
                        pixels(x, y).slice(0, 1),
                        [want],
                        0.004,
                        `${s} over ${b}`,
                    );
                }),
            );
        },
    );

    it.each(VIDEO_BLENDS)(
        'shows as much as its alpha and opacity let it: %s',
        async (blend) => {
            const tracks = [
                track(solid(0.7, 0.3, 0.5, 1)),
                track(CLOUD, { blend, opacity: 0.6 }),
            ];
            await playDrawings(tracks);
            await expectReference(tracks, 12, 9, 0.004);
        },
    );

    /** A white picture whose brightness is in its alpha, as a scope's beam is. */
    const beam = (level: number) => `beam: $v.solid(1, 1, 1, ${level})`;

    it('adds the light of a beam with add, and leaves the picture with multiply', async () => {
        const back = `back: $v.solid(0.6, 0.2, 0)`;
        for (const [blend, want] of [
            ['add', [0.9, 0.5, 0.3, 1]],
            ['multiply', [0.6, 0.2, 0, 1]],
        ] as const) {
            expectColor(
                await shown(
                    `${back}\n${beam(0.3)}.track({ blend: '${blend}' })`,
                ),
                want,
                0.004,
                blend,
            );
        }
    });

    it('adds two halves of white up to white', async () => {
        const half = `$v.solid(1, 1, 1, 0.5).track({ blend: 'add' })`;
        expect(await shown(`a: ${half}\nb: ${half}`)).toEqual([1, 1, 1, 1]);
        const three = await shown(`a: ${half}\nb: ${half}\nc: ${half}`);
        expect(three).toEqual([1, 1, 1, 1]);
    });

    it.each([`{ saturation: 0 }`, `{ hue: 0.2, saturation: 0.3 }`])(
        'takes white and black for what they are after %s',
        async (options) => {
            const white = `a: $v.solid(1, 1, 1).track(${options})`;
            const blended = (color: string, blend: string) =>
                `$v.solid(${color}).track({ blend: '${blend}' })`;
            expect(
                await shown(`${white}\nb: ${blended('0, 0, 0', 'colorBurn')}`),
            ).toEqual(WHITE);
            expect(
                await shown(
                    `${white}\nb: ${blended('1, 1, 1', 'difference')}\nc: ${blended('1, 1, 1', 'colorDodge')}`,
                ),
            ).toEqual(BLACK);
        },
    );

    it('changes at once, and compiles nothing', async () => {
        await play(`back: $v.solid(1, 0, 0)\nfront: $v.solid(0, 1, 0)`);
        expect((await bench.paint())(4, 4)).toEqual(GREEN);
        const device = await gpuDevice();
        const compiles = [
            vi.spyOn(device, 'createRenderPipelineAsync'),
            vi.spyOn(device, 'createRenderPipeline'),
        ];
        bench.strips = [{ blend: 'add', key: 'front', levels: DEFAULT_LEVELS }];
        expect((await bench.paint())(4, 4)).toEqual([1, 1, 0, 1]);
        for (const compile of compiles) expect(compile).not.toHaveBeenCalled();
    });
});

describe('the place of a video track', () => {
    it('leaves each pixel as it is when no option is set', async () => {
        await playDrawings([track(CHECKERBOARD)]);
        for (const [width, height] of [
            [16, 16],
            [31, 9],
            [257, 3],
        ]) {
            const pixels = await bench.paint(width, height);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    expect(pixels(x, y), `${x}, ${y} of ${width}`).toEqual(
                        CHECKERBOARD.picture(x, y),
                    );
                }
            }
        }
    });

    it('is a frame moved right and up, with the tracks under it around it', async () => {
        await play(`
back: $v.solid(0, 0, 1)
front: $v.solid(1, 0, 0).track({ zoom: 0.5, x: 0.25, y: 0.25 })`);
        const pixels = await bench.paint(16, 8);
        for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 16; x++) {
                expect(pixels(x, y), `${x}, ${y}`).toEqual(
                    x >= 8 && y < 4 ? RED : BLUE,
                );
            }
        }
    });

    it('covers part of each pixel its edge crosses', async () => {
        await play(`front: $v.solid(1, 1, 1).track({ zoom: 0.5, x: 0.03125 })`);
        const pixels = await bench.paint(16);
        const row = [3, 4, 5, 11, 12, 13].map((x) => pixels(x, 8)[0]);
        [0, 0.5, 1, 1, 0.5, 0].forEach((v, k) =>
            expect(row[k]).toBeCloseTo(v, 2),
        );
    });

    it.each([
        ['moved', { x: 0.3, y: -0.2 }],
        ['shrunk', { x: -0.1, y: 0.15, zoom: 0.6 }],
        ['shrunk to a few pixels', { x: 0.2, zoom: 0.11 }],
        ['shrunk to less than a pixel', { zoom: 0.02 }],
        ['enlarged', { x: 0.4, y: 0.4, zoom: 2.5 }],
        ['turned in hue', { hue: 0.3 }],
        ['turned back in hue', { hue: -0.45 }],
        ['washed out', { saturation: 0.3 }],
        ['more vivid', { saturation: 2 }],
        [
            'changed in every way',
            {
                hue: 0.15,
                opacity: 0.7,
                saturation: 1.6,
                x: 0.1,
                y: -0.1,
                zoom: 0.8,
            },
        ],
    ])('agrees with the reference: %s', async (_how, levels) => {
        const tracks = [track(solid(0.1, 0.4, 0.8, 1)), track(CLOUD, levels)];
        await playDrawings(tracks);
        await expectReference(tracks, 24, 16, 0.02);
    });

    it('averages a checkerboard to gray when it shrinks', async () => {
        await playDrawings([track(CHECKERBOARD)]);
        for (const zoom of [1 / 2, 1 / 4, 1 / 8, 1 / 16, 1 / 32]) {
            move('t0', { zoom, x: 0, y: 0 });
            await bench.paint(128);
            await bench.paint(128);
            const pixels = await bench.paint(128);
            const half = 64 * zoom;
            for (let k = Math.ceil(64 - half); k < 64 + half; k++) {
                expect(pixels(k, 64)[0], `zoom ${zoom}`).toBeCloseTo(0.5, 1);
                expect(pixels(64, k)[0], `zoom ${zoom}`).toBeCloseTo(0.5, 1);
            }
        }
    });

    it.each([
        [1 / 20, 4],
        [1 / 20, 5],
        [1 / 24, 3],
        [1 / 24, 4],
        [1 / 32, 4],
    ])(
        'does not flicker as fine lines move: zoom %f, a line every %i texels',
        async (zoom, period) => {
            await playDrawings([
                track({
                    picture: (x) => (x % period === 0 ? WHITE : BLACK),
                    wgsl: `vec4f(vec3f(select(0.0, 1.0, p.x % ${period}.0 == 0.0)), 1.0)`,
                }),
            ]);
            bench.frameSeconds = 1;
            for (let step = 0; step < 12; step++) {
                move('t0', { x: (step * 0.13) / 512, zoom });
                const pixels = await bench.paint(512, 128);
                for (const x of [254, 256, 258]) {
                    expect(
                        Math.abs(pixels(x, 64)[0] - 1 / period),
                        `step ${step}, pixel ${x}`,
                    ).toBeLessThan(0.01);
                }
            }
        },
    );

    it('averages a checkerboard too fine to take every texel of', async () => {
        await playDrawings([track(CHECKERBOARD)]);
        bench.frameSeconds = 1;
        for (const zoom of [1 / 48, 1 / 64, 1 / 100]) {
            // Moved by half a texel of the picture too, which even steps of two
            // texels would each read as the same color.
            for (const offset of [0, (0.5 * zoom) / 512]) {
                move('t0', { x: offset, y: offset, zoom });
                const pixels = await bench.paint(512);
                for (const [x, y] of [
                    [255, 255],
                    [256, 255],
                    [255, 256],
                    [256, 256],
                ]) {
                    expect(pixels(x, y)[0], `zoom ${zoom}`).toBeCloseTo(0.5, 1);
                }
            }
        }
    });

    it('never darkens the edge of a half transparent white shape', async () => {
        const shape: Drawing = {
            picture: (x) => (x < 7 ? [1, 1, 1, 0.5] : [0, 0, 0, 0]),
            wgsl: 'select(vec4f(0.0), vec4f(1.0, 1.0, 1.0, 0.5), p.x < 7.0)',
        };
        for (const levels of [
            {},
            { x: 0.03 },
            { zoom: 0.7 },
            { zoom: 0.3 },
            { zoom: 1.7 },
        ]) {
            const gray = 0.8;
            await playDrawings([
                track(solid(gray, gray, gray, 1)),
                track(shape, levels),
            ]);
            const pixels = await bench.paint(16);
            for (let y = 0; y < 16; y++) {
                for (let x = 0; x < 16; x++) {
                    expect(
                        pixels(x, y)[0],
                        `${x}, ${y} with ${JSON.stringify(levels)}`,
                    ).toBeGreaterThanOrEqual(gray - 0.002);
                }
            }
        }
    });

    it('shows nothing at a zoom of 0', async () => {
        const front = `front: $v.solid(1, 0, 0)`;
        expect(
            await shown(`back: $v.solid(0, 0, 1)\n${front}.track({ zoom: 0 })`),
        ).toEqual(BLUE);
        expect(
            await shown(
                `_front: $v.solid(1, 0, 0).track({ zoom: 0 })\nb: front`,
            ),
        ).toEqual(BLACK);
    });
});

it('mixes several tracks as the reference does', async () => {
    const tracks = [
        track(CLOUD, { hue: 0.2, zoom: 1.4 }),
        track(CLOUD, { blend: 'screen', opacity: 0.8, x: -0.2, zoom: 0.7 }),
        track(CLOUD, { blend: 'difference', saturation: 1.5, y: 0.3 }),
        track(CLOUD, { blend: 'softLight', hue: -0.3, x: 0.1, zoom: 0.9 }),
        track(CLOUD, { blend: 'add', opacity: 0.4, y: -0.1, zoom: 0.5 }),
    ];
    await playDrawings(tracks);
    await expectReference(tracks, 24, 16, 0.03);
});

describe('the colors of a video track', () => {
    it.each([0.2, 0.7, -0.35])('turn as .hue(%f) turns them', async (hue) => {
        const pic = `$v.solid(0.9, 0.5, 0.2)`;
        const want = await shown(`a: ${pic}.hue(${hue})`);
        expectColor(
            await shown(`a: ${pic}.track({ hue: ${hue} })`),
            want,
            0.004,
            'hue',
        );
    });

    it.each([0, 0.5, 2])('change as .saturate(%f) does', async (amount) => {
        const pic = `$v.solid(0.9, 0.5, 0.2)`;
        const want = await shown(`a: ${pic}.saturate(${amount})`);
        expectColor(
            await shown(`a: ${pic}.track({ saturation: ${amount} })`),
            want,
            0.004,
            'saturation',
        );
    });
});

describe("the name of a video track's picture", () => {
    it('is the picture as the mixer places and colors it, faded by the opacity', async () => {
        const levels = {
            hue: 0.2,
            saturation: 1.4,
            x: 0.2,
            y: -0.1,
            zoom: 0.6,
        };
        await playDrawings([track(CLOUD, levels)]);
        const stacked = await bench.paint(24, 16);
        for (const opacity of [1, 0.6]) {
            const { video } = exec(`_t0: $v.solid(0, 0, 0)\nseen: t0`);
            drawAs(video!.tracks[0], CLOUD);
            bench.painter.show(null);
            await bench.show(video!, [
                { ...track(CLOUD, { ...levels, opacity }), key: 't0' },
            ]);
            bench.hidden.add('t0');
            const read = await bench.paint(24, 16);
            for (let y = 0; y < 16; y++) {
                for (let x = 0; x < 24; x++) {
                    expectColor(
                        read(x, y).slice(0, 3),
                        stacked(x, y)
                            .slice(0, 3)
                            .map((v) => v * opacity),
                        0.006,
                        `pixel ${x}, ${y} at ${opacity}`,
                    );
                }
            }
        }
    });

    it('gives half the light of a half faded track, which covers half', async () => {
        const half = `half: $v.solid(1, 0.5, 0).track({ opacity: 0.5, blend: 'add' })`;
        bench.hidden.add('half');
        for (const [read, want] of [
            [`half`, [0.5, 0.25, 0, 1]],
            [`half.a`, [0.5, 0.5, 0.5, 1]],
            [`half.r`, [0.5, 0.5, 0.5, 1]],
            [`$v.solid(0, 0, 1).add(half)`, [0.5, 0.25, 1, 1]],
            [`$v.solid(0, 0, 1).layer(half)`, [0.5, 0.25, 0.5, 1]],
        ] as const) {
            expectColor(
                await shown(`${half}\nseen: ${read}`),
                want,
                0.004,
                read,
            );
        }
    });

    it('gives nothing once the track is faded out, and draws no picture for it', async () => {
        await play(`
back: $v.solid(0, 1, 0).track({ opacity: 0 })
front: $v.solid(1, 0, 0).add(back)`);
        const drawn = vi.spyOn(bench.painter.program!.tracks[0].pass!, 'draw');
        expect((await bench.paint())(4, 4)).toEqual(RED);
        expect(drawn).not.toHaveBeenCalled();
    });
});

describe('a level of a video track', () => {
    /** The gray in the middle of the next frame. */
    const gray = async () => (await bench.paint())(4, 4)[0];
    const WHITE_TRACK = `a: $v.solid(1, 1, 1)`;

    it('glides to a new value over 0.03 seconds', async () => {
        await play(WHITE_TRACK);
        bench.frameSeconds = 0.01;
        expect(await gray()).toBe(1);
        move('a', { opacity: 0.1 });
        for (const want of [0.7, 0.4, 0.1, 0.1]) {
            expect(await gray()).toBeCloseTo(want, 2);
        }
    });

    it('carries its glide over an update, where a new track starts at its value', async () => {
        await play(WHITE_TRACK);
        bench.frameSeconds = 0.01;
        await bench.paint();
        const next = exec(`
a: $v.solid(1, 1, 1).hue(0.1).track({ opacity: 0.1 })
b: $v.solid(1, 0, 0).track({ opacity: 0.5, blend: 'add' })`);
        await bench.show(next.video!, next.patch.mixer!.video!.strips);
        for (const want of [0.7, 0.4, 0.1]) {
            const [r, g] = (await bench.paint())(4, 4);
            expect(g).toBeCloseTo(want, 2);
            expect(r).toBeCloseTo(Math.min(1, want + 0.5), 2);
        }
    });

    it('starts at its value when its track comes back', async () => {
        await play(WHITE_TRACK);
        await bench.paint();
        await bench.show(exec(`b: $v.solid(0, 0, 0)`).video!);
        await bench.paint();
        const { patch, video } = exec(`${WHITE_TRACK}.track({ opacity: 0.2 })`);
        await bench.show(video!, patch.mixer!.video!.strips);
        expect(await gray()).toBeCloseTo(0.2, 2);
    });

    it('is held in its range, a number and a slider alike', async () => {
        for (const [options, want] of [
            ['opacity: 7', [0.9, 0.5, 0.2]],
            ['opacity: -1', [0, 0, 0]],
            ['saturation: -3', [0.563, 0.563, 0.563]],
            ['zoom: -2', [0, 0, 0]],
            ['x: 5, zoom: 4', [0.9, 0.5, 0.2]],
            // A whole turn and a quarter.
            [
                'hue: 1.25',
                (await shown(`a: $v.solid(0.9, 0.5, 0.2).hue(0.25)`)).slice(
                    0,
                    3,
                ),
            ],
        ] as const) {
            const written = `a: $v.solid(0.9, 0.5, 0.2).track({ ${options} })`;
            expectColor(await shown(written), want, 0.004, options);
            const [level, value] = options.split(/: |, /);
            await play(
                written.replace(
                    `${level}: ${value}`,
                    `${level}: $slider('S', 0, 0, 1)`,
                ),
            );
            bench.painter.program!.setSlot(0, Number(value));
            expectColor(
                (await bench.paint())(4, 4),
                want,
                0.004,
                `slider ${options}`,
            );
        }
    });

    it('follows a slider at once', async () => {
        await play(
            `a: $v.solid(1, 1, 1).track({ opacity: $slider('A', 0.25, 0, 1) })`,
        );
        expect(await gray()).toBeCloseTo(0.25, 2);
        bench.painter.program!.setSlot(0, 0.75);
        expect(await gray()).toBeCloseTo(0.75, 2);
        bench.painter.program!.setSlot(0, NaN);
        expect(await gray()).toBe(1);
    });

    it('follows an audio signal at once', async () => {
        const source = `a: $v.solid(1, 1, 1).track({ opacity: $sine('1hz') })`;
        await play(source);
        const { tap } = bench.painter.program!.tapSlots[0];
        for (const [k, level] of [0.25, 0.75].entries()) {
            bench.painter.audio.clear();
            bench.painter.audio.push([
                {
                    head: 48_000 * (k + 1),
                    sampleRate: 48_000,
                    samples: new Float32Array(9600).fill(level),
                    tap,
                },
            ]);
            bench.painter.audio.advance(performance.now());
            expect(await gray()).toBeCloseTo(level, 2);
        }
    });

    it('glides from where a signal left it when a number takes over', async () => {
        await play(
            `a: $v.solid(1, 1, 1).track({ opacity: $slider('A', 0.4, 0, 1) })`,
        );
        bench.frameSeconds = 0.01;
        await bench.paint();
        const { patch, video } = exec(WHITE_TRACK);
        await bench.show(video!, patch.mixer!.video!.strips);
        for (const want of [0.6, 0.8, 1]) {
            expect(await gray()).toBeCloseTo(want, 2);
        }
    });
});
