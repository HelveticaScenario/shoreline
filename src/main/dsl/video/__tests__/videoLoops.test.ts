/// <reference types="@webgpu/types" />
import type { VideoLevels } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LEVELS } from '../../../../shared/video/__tests__/stripState';
import { PaintBench } from './gpuPaint';
import { gpuDevice } from './gpuValidation';
import { exec } from './videoExec';

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
    // Long enough for a level to reach its new value within two frames.
    bench.frameSeconds = 1;
});
afterEach(() => {
    bench.painter.destroy();
    vi.restoreAllMocks();
});

const RED = [1, 0, 0, 1];
const GREEN = [0, 1, 0, 1];
const BLUE = [0, 0, 1, 1];
const BLACK = [0, 0, 0, 1];
const WHITE = [1, 1, 1, 1];

/** The middle of the next frame. */
const middle = async (time = 0) => (await bench.paint(8, 8, time))(4, 4);

/** The red of the middle, once every glide has ended and it has gone through a picture. */
async function settled(): Promise<number> {
    for (let k = 0; k < 8; k++) await middle();
    return (await middle())[0];
}

/** Changes the options of a track that plays. */
function move(key: string, levels: VideoLevels) {
    bench.strips = bench.strips.map((strip) =>
        strip.key === key
            ? { ...strip, levels: { ...DEFAULT_LEVELS, ...levels } }
            : strip,
    );
}

describe('a numbered picture', () => {
    it('is not on the screen, and is read there with $v.src', async () => {
        await bench.play(`loop$1: $v.solid(1, 0, 0)`);
        await middle();
        expect(await middle()).toEqual(BLACK);
        expect(bench.painter.program!.hasOutput).toBe(false);

        await bench.play(`back: $v.solid(0, 0, 1)\nloop$1: $v.solid(1, 0, 0)`);
        await middle();
        expect(await middle()).toEqual(BLUE);

        await bench.play(
            `back: $v.solid(0, 0, 1)\nloop$1: $v.solid(1, 0, 0)\nshow: $v.src(1)`,
        );
        await middle();
        expect(await middle()).toEqual(RED);
        expect(bench.painter.program!.hasOutput).toBe(true);
    });

    it.each([
        `loop$1: $v.solid($v.time, 0, 0)\nshow: $v.src(1)`,
        `show: $v.src(1)\nloop$1: $v.solid($v.time, 0, 0)`,
    ])('is read as the last frame finished it: %s', async (source) => {
        await bench.play(source);
        const seen: number[] = [];
        for (const time of [0.2, 0.4, 0.6, 0.8]) {
            seen.push((await middle(time))[0]);
        }
        [0, 0.2, 0.4, 0.6].forEach((v, k) => expect(seen[k]).toBeCloseTo(v, 2));
    });

    it('has the tracks of its number, the lower lines on top', async () => {
        const red = `red$1: $v.solid(1, 0, 0)`;
        const green = `green$1: $v.solid(0, 1, 0)`;
        const others = `blue$2: $v.solid(0, 0, 1)\nshow: $v.src(1)`;
        for (const [lines, want] of [
            [[red, green], GREEN],
            [[green, red], RED],
        ] as const) {
            await bench.play([...lines, others].join('\n'));
            await middle();
            expect(await middle()).toEqual(want);
        }
        await bench.play(
            `${red}\nhalf$1: $v.solid(0, 1, 0, 0.5)\nadded$1: $v.solid(0, 0, 1).track({ blend: 'add' })\n${others}`,
        );
        await middle();
        const [r, g, b, a] = await middle();
        expect(r).toBeCloseTo(0.5, 2);
        expect(g).toBeCloseTo(0.5, 2);
        expect([b, a]).toEqual([1, 1]);
    });

    it('lets what is under it through where no track covers it, from the first frame', async () => {
        const source = `back: $v.solid(0, 0, 1)\nloop$1: $v.solid(1, 0, 0, 0)\nshow: $v.src(1)`;
        await bench.play(source);
        expect(await middle()).toEqual(BLUE);
        expect(await middle()).toEqual(BLUE);
        await bench.play(`${source}\nalpha: $v.src(1).a`);
        expect(await middle()).toEqual(BLACK);
    });

    it('covers what is under it where a track does, black too', async () => {
        await bench.play(
            `back: $v.solid(0, 0, 1)\nloop$1: $v.solid(0, 0, 0)\nshow: $v.src(1)`,
        );
        await middle();
        expect(await middle()).toEqual(BLACK);
    });

    it('is empty on the frame after its track is muted', async () => {
        await bench.play(
            `back: $v.solid(0, 0, 1)\nloop$1: $v.src(1).add($v.solid(1, 0, 0))\nshow: $v.src(1)`,
        );
        await middle();
        expect(await middle()).toEqual(RED);
        bench.muted.add('loop');
        expect(await middle()).toEqual(RED);
        expect(await middle()).toEqual(BLUE);
        bench.muted.clear();
        await middle();
        expect(await middle()).toEqual(RED);
    });

    it('is left as it is by a solo in another, as the screen is', async () => {
        await bench.play(`
red: $v.solid(1, 0, 0)
low$1: $v.solid(0, 1, 0)
S_high$1: $v.solid(0, 0, 1).track({ blend: 'add' })
show: $v.src(1).track({ blend: 'add' })`);
        // What the engine makes of the solo.
        bench.hidden.add('low');
        await middle();
        expect(await middle()).toEqual([1, 0, 1, 1]);
        bench.hidden.clear();
        await middle();
        expect(await middle()).toEqual([1, 1, 1, 1]);
    });

    it('feeds a preview and $v.toCV', async () => {
        await bench.play(`
loop$1: $v.solid(1, 0, 0)
const seen = $v.src(1).preview()
bass: $saw('c2').amp($v.src(1).toCV())
back: $v.solid(0, 0, 0)`);
        for (let k = 0; k < 3; k++) await middle();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(4));
        for (const { frame } of bench.previews.slice(2)) {
            expect([...frame.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
        }
    });

    it('is neither drawn nor kept while nothing reads it', async () => {
        const made = vi.spyOn(await gpuDevice(), 'createTexture');
        const program = await bench.play(
            `back: $v.solid(0, 0, 1)\nloop$1: $v.solid(1, 0, 0)`,
        );
        const drawn = vi.spyOn(program.tracks[1].pass!, 'draw');
        expect(await middle()).toEqual(BLUE);
        expect(drawn).not.toHaveBeenCalled();
        const frames = made.mock.calls.filter(
            ([{ format }]) => format === 'rgba16float',
        );
        expect(frames.map(([{ size }]) => size)).toEqual([[8, 8, 2]]);
    });

    it('is transparent when WebGPU rejects its only track', async () => {
        const { video } = exec(
            `back: $v.solid(0, 0, 1)\nloop$1: $v.solid(1, 0, 0)\nshow: $v.src(1)`,
        );
        video!.tracks[1].pass.wgsl = 'not wgsl';
        const program = await bench.show(video!);
        expect(program.errors[0]).toMatch(/^track loop: /);
        await middle();
        expect(await middle()).toEqual(BLUE);
    });
});

describe('a loop through a numbered picture', () => {
    /** A picture that takes in its own last frame, and one that shows it. */
    const loop = (value: string) => `loop$1: ${value}\nshow: $v.src(1)`;

    it('takes in as much as the fader lets it', async () => {
        await bench.play(loop(`$v.src(1).add($v.solid(0.2, 0, 0))`));
        expect(await settled()).toBe(1);
        // Each frame is half of the last one with 0.2 added, which ends at 0.2.
        move('loop', { opacity: 0.5 });
        expect(await settled()).toBeCloseTo(0.2, 2);
    });

    it('fades away by its fader, frame by frame', async () => {
        await bench.play(loop(`$v.solid(1, 0, 0)`));
        await middle();
        await bench.play(loop(`$v.src(1)`));
        for (let k = 0; k < 3; k++) expect(await middle()).toEqual(RED);
        // The fader glides over the first of these frames.
        move('loop', { opacity: 0.5 });
        for (const want of [1, 2 / 3, 1 / 3, 1 / 6, 1 / 12]) {
            expect((await middle())[0]).toBeCloseTo(want, 2);
        }
    });

    it('stays white up to its edge as it grows', async () => {
        for (const value of [
            `$v.src(1).scale(1.01)`,
            `$v.src(1).scale(1.01).rotate(0.01)`,
        ]) {
            await bench.play(loop(`$v.solid(1, 1, 1)`));
            await bench.paint(16, 9);
            await bench.play(loop(value));
            for (let k = 0; k < 60; k++) await bench.paint(16, 9);
            const pixels = await bench.paint(16, 9);
            for (let y = 0; y < 9; y++) {
                for (let x = 0; x < 16; x++) {
                    expect(pixels(x, y), `${x}, ${y}`).toEqual(WHITE);
                }
            }
        }
    });

    it('holds each channel from 0 to 1', async () => {
        for (const [step, back, want] of [
            [0.5, -0.25, 0.75],
            [-0.5, 0.25, 0.25],
        ]) {
            await bench.play(loop(`$v.src(1).add($v.solid(${step}, 0, 0))`));
            for (let k = 0; k < 10; k++) await middle();
            await bench.play(loop(`$v.src(1).add($v.solid(${back}, 0, 0))`));
            await middle();
            expect((await middle())[0]).toBeCloseTo(want, 2);
        }
    });

    it.each([
        ['clamp', [BLUE, BLUE]],
        ['repeat', [GREEN, RED]],
        ['mirror', [GREEN, BLUE]],
    ])('reads past the border with %s', async (edge, want) => {
        // Green, with a blue pixel at the left and a red one at the right, all
        // moved four pixels to the right.
        await bench.play(`
loop$1: $v.solid(0, 1, 0)
right$1: $v.solid(1, 0, 0, $v.ramp().range(-14.5, 0.5).mult(100))
left$1: $v.solid(0, 0, 1, $v.ramp().range(1.5, -14.5).mult(100))
show: $v.src(1, { edge: '${edge}' as 'clamp' }).scroll(0.25)`);
        await bench.paint(16);
        const pixels = await bench.paint(16);
        expect([pixels(0, 8), pixels(3, 8)]).toEqual(want);
        expect(pixels(4, 8)).toEqual(BLUE);
        expect(pixels(5, 8)).toEqual(GREEN);
    });

    it.each([
        ['right', 'scroll(1 / 64)', false],
        ['left', 'scroll(-1 / 64)', false],
        ['up', 'scroll(0, 1 / 64)', true],
        ['down', 'scroll(0, -1 / 64)', true],
    ])(
        'comes back on the other side as it creeps %s and repeats',
        async (_, scroll, isVertical) => {
            // The light of each column, or row, of a picture whose every frame
            // moves it by a quarter of a pixel.
            const light = async () => {
                const pixels = await bench.paint(16);
                return Array.from(
                    { length: 16 },
                    (_x, k) => (isVertical ? pixels(8, k) : pixels(k, 8))[0],
                );
            };
            // A GPU may round what it stores down, which costs each frame a little.
            const expectAllLight = (levels: number[]) => {
                const total = levels.reduce((sum, level) => sum + level, 0);
                expect(Math.abs(total - 8)).toBeLessThan(0.25);
            };
            const where = isVertical ? `$v.ramp('vertical')` : '$v.ramp()';
            await bench.play(loop(`$v.solid(${where}.range(50, -50), 0, 0)`));
            await bench.paint(16);
            await bench.play(loop(`$v.src(1, { edge: 'repeat' }).${scroll}`));
            const first = await light();
            expectAllLight(first);
            // Half a round swaps the lit half with the dark one, however blurred.
            for (let k = 0; k < 31; k++) await bench.paint(16);
            const half = await light();
            expectAllLight(half);
            half.forEach((level, k) => {
                const wasLit = first[(k + 8) % 16] > 0.5;
                expect(level > 0.5, `${k}`).toBe(wasLit);
            });
            for (let k = 0; k < 31; k++) await bench.paint(16);
            const round = await light();
            expectAllLight(round);
            round.forEach((level, k) => {
                expect(level > 0.5, `${k}`).toBe(first[k] > 0.5);
            });
        },
    );

    it('goes through two pictures that read each other', async () => {
        await bench.play(`
a$1: $v.src(2).add($v.solid(0.1, 0, 0))
b$2: $v.src(1).add($v.solid(0.1, 0, 0))
show: $v.src(1)`);
        const seen: number[] = [];
        for (let k = 0; k < 5; k++) seen.push((await middle())[0]);
        [0, 0.1, 0.2, 0.3, 0.4].forEach((v, k) =>
            expect(seen[k]).toBeCloseTo(v, 2),
        );
    });

    it('survives an update that adds, removes or moves tracks', async () => {
        await bench.play(loop(`$v.solid(1, 0, 0)`));
        await middle();
        await bench.play(`show: $v.src(1)\nloop$1: $v.src(1)`);
        expect(await middle()).toEqual(RED);
        await bench.play(
            `far$2: $v.src(2)\nother$1: $v.src(1).swiz('brg')\nshow: $v.src(1)`,
        );
        expect(await middle()).toEqual(RED);
        expect(await middle()).toEqual(GREEN);
        await bench.play(`far$2: $v.src(2)\nshow: $v.src(2)`);
        await middle();
        await bench.play(loop(`$v.src(1)`));
        expect(await middle()).toEqual(BLACK);
    });

    it('survives a resize, and carries on at the new size', async () => {
        await bench.play(loop(`$v.solid($v.ramp().range(50, -50), 0, 0)`));
        await bench.paint(16, 16);
        await bench.play(loop(`$v.src(1)`));
        for (const [width, height] of [
            [32, 20],
            [12, 40],
            [12, 40],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(1, 1)).toEqual(RED);
            expect(pixels(1, height - 2)).toEqual(RED);
            expect(pixels(width - 2, 1)).toEqual(BLACK);
        }
    });
});

describe('$v.src(0)', () => {
    it('reads the last frame of the screen', async () => {
        await bench.play(`
back: $v.solid($v.time, 0, 0)
last: $v.src(0).swiz('grb').track({ blend: 'add' })`);
        await middle(0.25);
        const [r, g] = await middle(0.5);
        expect(r).toBeCloseTo(0.5, 2);
        expect(g).toBeCloseTo(0.25, 2);
        // The screen of the last frame had green, which comes back as red.
        expect((await middle(0.5))[0]).toBeCloseTo(0.75, 2);
    });

    it('is before the main function and the main fader', async () => {
        await bench.play(`
back: $v.solid($v.time, 0, 0)
$v.setMainOpacity(0.5)
$v.setEndOfChainCb((mix) => $v.src(0).add(mix.swiz('grb')))`);
        await middle(0.4);
        const [r, g] = await middle(0.8);
        expect(r).toBeCloseTo(0.2, 2);
        expect(g).toBeCloseTo(0.4, 2);
    });

    it('survives a resize and an update', async () => {
        await bench.play(`low: $v.src(0)\nback: $v.solid(1, 0, 0)`);
        await middle();
        await bench.play(`low: $v.src(0)`);
        expect((await bench.paint(20, 12))(3, 3)).toEqual(RED);
        expect((await bench.paint(9, 30))(3, 3)).toEqual(RED);
    });
});
