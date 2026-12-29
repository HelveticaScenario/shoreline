/// <reference types="@webgpu/types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Compositor } from '../../../../renderer/video/Compositor';
import { CELL } from '../../../../renderer/video/StripSheet';
import { type Pixels, PaintBench } from './gpuPaint';
import { gpuDevice } from './gpuValidation';
import { exec } from './videoExec';

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
});
afterEach(() => {
    bench.painter.destroy();
    vi.restoreAllMocks();
});

const RED = [1, 0, 0, 1];
const GREEN = [0, 1, 0, 1];
const BLUE = [0, 0, 1, 1];
const BLACK = [0, 0, 0, 1];

/** Every pixel of a picture as large as a cell. */
const all = (pixels: Pixels) =>
    Array.from({ length: CELL.width * CELL.height }, (_, k) =>
        pixels(k % CELL.width, Math.floor(k / CELL.width)),
    );

/** The largest difference of a channel between two pictures as large as a cell. */
function difference(seen: Pixels, want: Pixels): number {
    const wanted = all(want).flat();
    return Math.max(
        ...all(seen)
            .flat()
            .map((v, k) => Math.abs(v - wanted[k])),
    );
}

/** The middle of what the strip of `key` shows. */
const middle = (key: string) =>
    bench.pictures.get(key)!(CELL.width / 2, CELL.height / 2);

/** Puts the strips of `keys` on view, and paints one frame. */
async function view(keys: string[], width = 16, height = 9) {
    bench.onView = keys;
    return bench.paint(width, height);
}

describe("the picture in a track's strip", () => {
    it('is the whole frame, with black beside it in another shape', async () => {
        await bench.play(`pic: $v.solid($v.ramp().range(50, -50), 1, 0)`);
        const rows = 63;
        await view(['pic'], 64, 64);
        const square = bench.pictures.get('pic')!;
        // As high as the cell, so 126 of its 224 pixels wide.
        expect([48, 50, 173, 175].map((x) => square(x, rows)[1])).toEqual([
            0, 1, 1, 0,
        ]);
        expect([80, 144].map((x) => square(x, rows)[0])).toEqual([1, 0]);

        bench.painter.show(null);
        await bench.play(`pic: $v.solid(0, 1, 0)`);
        await view(['pic'], 128, 32);
        const wide = bench.pictures.get('pic')!;
        // As wide as the cell, so 56 of its 126 pixels high.
        expect([34, 36, 89, 91].map((y) => wide(0, y))).toEqual([
            BLACK,
            GREEN,
            GREEN,
            BLACK,
        ]);
        expect(wide(223, 62)).toEqual(GREEN);
    });

    it.each(['', '.track({ zoom: 0.6, x: 0.2, y: -0.1 })'])(
        'is what the screen shows of the track alone, over black: %s',
        async (options) => {
            const picture = `$v.osc(9, 0, 0.8).rotate(0.4).mask($v.shape(0.7))`;
            await bench.play(`pic: ${picture}${options}`);
            const screen = await view(['pic'], CELL.width, CELL.height);
            expect(
                difference(bench.pictures.get('pic')!, screen),
            ).toBeLessThanOrEqual(0.005);

            const [width, height] = [CELL.width * 4, CELL.height * 4];
            bench.painter.show(null);
            await bench.play(`pic: ${picture}${options}`);
            const large = await view(['pic'], width, height);
            // The mean of the pixels of the screen that one of the cell stands for.
            const shrunk: Pixels = (x, y) =>
                [0, 1, 2, 3].map((channel) => {
                    let sum = 0;
                    for (let k = 0; k < 16; k++) {
                        const pixel = large(4 * x + (k % 4), 4 * y + (k >> 2));
                        sum += pixel[channel];
                    }
                    return sum / 16;
                });
            expect(
                difference(bench.pictures.get('pic')!, shrunk),
            ).toBeLessThanOrEqual(0.02);
        },
    );

    it('follows the place, zoom and color knobs, not the fader, a mute, a solo or the blend', async () => {
        await bench.play(`
back: $v.solid(0, 0, 1)
pic: $v.solid(1, 0, 0).track({ zoom: 0.5, x: 0.25, y: 0.25, hue: 1 / 3, blend: 'multiply', opacity: 0 })
gray: $v.solid(1, 0, 0).track({ saturation: 0 })`);
        bench.muted.add('pic');
        bench.hidden.add('gray');
        await view(['pic', 'gray']);
        const picture = bench.pictures.get('pic')!;
        expect(picture(168, 31)).toEqual(GREEN);
        for (const [x, y] of [
            [100, 31],
            [168, 70],
        ]) {
            expect(picture(x, y)).toEqual(BLACK);
        }
        const [r, g, b] = middle('gray');
        expect(r).toBeCloseTo(0.2125, 2);
        expect([g, b]).toEqual([r, r]);
    });

    it('shows a muted track with the tracks it reads by name', async () => {
        await bench.play(`
red$1: $v.solid(1, 0, 0)
both: red.add($v.solid(0, 0, 1))
back: $v.solid(0, 1, 0)`);
        bench.muted.add('both');
        expect((await view(['both']))(8, 4)).toEqual(GREEN);
        expect(middle('both')).toEqual([1, 0, 1, 1]);
        bench.muted.add('red');
        await bench.paint(16, 9);
        await bench.paint(16, 9);
        expect(middle('both')).toEqual(BLUE);
    });

    it('shows the processed mix of a group, and its tracks while it is closed', async () => {
        await bench.play(`
dot$shapes: $v.solid(1, 0, 0)
shapes: $v.group((mix) => mix.swiz('grb'))
back: $v.solid(0, 0, 1)`);
        bench.muted.add('shapes');
        expect((await view(['dot', 'shapes']))(8, 4)).toEqual(BLUE);
        expect(middle('dot')).toEqual(RED);
        expect(middle('shapes')).toEqual(GREEN);
    });

    it('is black for a track that the patch lacks or whose pass WebGPU rejects', async () => {
        const { patch, video } = exec(
            `bad: $v.solid(1, 0, 0)\npic: $v.solid(1, 0, 0)`,
        );
        const { strips } = patch.mixer!.video!;
        video!.tracks[0].pass.wgsl = 'not wgsl';
        await bench.show(video!, strips);
        await view(['bad', 'pic', 'other']);
        expect(['bad', 'pic', 'other'].map(middle)).toEqual([
            BLACK,
            RED,
            BLACK,
        ]);

        video!.tracks[1].pass.wgsl = 'not wgsl';
        await bench.show(video!, strips);
        await view(['pic']);
        expect(middle('pic')).toEqual(BLACK);
    });

    it('has a cell of its own for each of more tracks than fit one row', async () => {
        const levels = Array.from({ length: 40 }, (_, k) => k / 40);
        await bench.play(
            levels.map((v, k) => `t${k}$1: $v.solid(${v}, 1, 0)`).join('\n'),
        );
        await view(levels.map((_, k) => `t${k}`));
        levels.forEach((v, k) => {
            const [red, green] = middle(`t${k}`);
            expect(red, `t${k}`).toBeCloseTo(v, 2);
            expect(green).toBe(1);
        });
    });
});

/** Tracks that show, that are muted, soloed away, read, grouped and unread, with loops and delays. */
const BUSY = `
red$1: $v.solid($v.time, 0.2, 0, $v.shape(0.5))
loop$1: $v.src(1).scale(1.02).mult(0.9)
far$2: $v.osc(5)
late: $v.osc(3, $v.time).frameDelay(2)
dot$shapes: $v.solid(0, $v.time, 0).mask($v.shape(0.3))
ring$shapes: late.mult(0.5)
shapes: $v.group((mix) => mix.frameDelay(1)).track({ opacity: 0.5 })
quiet: $v.osc(7).add(far).add(shapes)
show: $v.src(1).track({ blend: 'add', x: 0.1 })
$v.setEndOfChainCb((mix) => mix.add($v.src(0).mult(0.3)))`;
const KEYS = [
    'red',
    'loop',
    'far',
    'late',
    'dot',
    'ring',
    'shapes',
    'quiet',
    'show',
];

describe('strips on view', () => {
    it('leave the screen, the loops and the frame delays as they are', async () => {
        const { width, height } = CELL;
        /** Seven frames of `BUSY`; `before` runs ahead of each. */
        async function frames(before: (k: number) => Promise<void>) {
            bench.painter.show(null);
            await bench.play(BUSY);
            bench.muted.add('quiet').add('dot').add('loop');
            bench.hidden.add('far');
            const seen: number[][][] = [];
            for (let k = 0; k < 7; k++) {
                await before(k);
                if (k === 4) bench.muted.delete('loop');
                seen.push(all(await bench.paint(width, height, k / 7)));
            }
            return seen;
        }
        const alone = await frames(async () => {});
        const watched = await frames(async (k) => {
            bench.onView = k === 3 ? [] : KEYS;
            if (k === 5) await bench.paintHeldStrips();
        });
        expect(alone[6].some(([r]) => r > 0.1)).toBe(true);
        watched.forEach((frame, k) =>
            expect(
                frame.every((pixel, at) =>
                    pixel.every((v, c) => v === alone[k][at][c]),
                ),
                `frame ${k}`,
            ).toBe(true),
        );
    });

    it('are all that has a hidden track drawn, on every other frame', async () => {
        const program = await bench.play(
            `pic: $v.solid(1, 0, 0)\nback: $v.solid(0, 0, 1)`,
        );
        const pic = vi.spyOn(program.tracks[0].pass!, 'draw');
        const fill = vi.spyOn(Compositor.prototype, 'fill');
        bench.muted.add('pic');
        await view([]);
        await view([]);
        expect(pic).not.toHaveBeenCalled();
        expect(fill).not.toHaveBeenCalled();
        for (let k = 0; k < 4; k++) await view(['pic']);
        expect(pic).toHaveBeenCalledTimes(2);
        expect(fill).toHaveBeenCalledTimes(2);
    });

    it('show the last frame while no other is drawn, and black for a track it left out', async () => {
        const source = `quiet: $v.solid(1, 0, 0)\npic: $v.solid($v.time, 0, 0)`;
        await bench.play(source);
        bench.muted.add('quiet');
        await bench.paint(16, 9, 0.25);
        await bench.paint(16, 9, 0.75);
        const submit = vi.spyOn((await gpuDevice()).queue, 'submit');
        bench.onView = ['quiet', 'pic'];
        await bench.paintHeldStrips();
        // One for the pictures, and one to read them back.
        expect(submit).toHaveBeenCalledTimes(2);
        expect(middle('quiet')).toEqual(BLACK);
        expect(middle('pic')[0]).toBeCloseTo(0.75, 2);

        // The second frame leaves `quiet` out, and its picture stays.
        await bench.paint(16, 9, 0.5);
        await bench.paint(16, 9, 0.25);
        await bench.paintHeldStrips();
        expect(middle('quiet')).toEqual(RED);
        expect(middle('pic')[0]).toBeCloseTo(0.25, 2);

        bench.painter.show(null);
        await bench.paintHeldStrips();
        expect(['quiet', 'pic'].map(middle)).toEqual([BLACK, BLACK]);
    });

    it('never show the picture that another track left in a layer', async () => {
        await bench.play(`a: $v.solid(1, 0, 0)\nb: $v.solid(0, 1, 0)`);
        await bench.paint(16, 9);
        await bench.play(`b: $v.solid(0, 1, 0)\na: $v.solid(1, 0, 0)`);
        bench.muted.add('a').add('b');
        await bench.paint(16, 9);
        bench.onView = ['a', 'b'];
        await bench.paintHeldStrips();
        expect(['a', 'b'].map(middle)).toEqual([BLACK, BLACK]);
    });
});
