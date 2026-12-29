/// <reference types="@webgpu/types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintBench } from './gpuPaint';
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
const BLACK = [0, 0, 0, 1];

/** The middle of the next frame. */
const middle = async (time = 0) => (await bench.paint(8, 8, time))(4, 4);
const near = (color: number[]) => color.map((v) => expect.closeTo(v, 2));

const RED_BACK = `back: $v.solid(1, 0, 0)\n`;

/** Ways a patch can use the screen; each shows the red of its track. */
const PATCHES = {
    'as it is': RED_BACK,
    'with a main function': `${RED_BACK}$v.setEndOfChainCb((mix) => mix)`,
    'that $v.src(0) reads': `${RED_BACK}const seen = $v.src(0).preview()`,
};

describe('the main fader', () => {
    it.each(Object.entries(PATCHES))(
        'fades the screen %s to black',
        async (_how, source) => {
            await bench.play(source);
            expect(await middle()).toEqual(RED);
            for (const opacity of [0.5, 0]) {
                await bench.play(`${source}\n$v.setMainOpacity(${opacity})`);
                await middle();
                await middle();
                expect(await middle()).toEqual(near([opacity, 0, 0, 1]));
            }
        },
    );

    it('glides to a new value over 0.03 seconds, through an update as well', async () => {
        await bench.play(RED_BACK);
        bench.frameSeconds = 0.01;
        await middle();
        bench.mainOpacity = 0.1;
        for (const want of [0.7, 0.4, 0.1, 0.1]) {
            expect(await middle()).toEqual(near([want, 0, 0, 1]));
        }
        await bench.play(`front: $v.solid(1, 0, 0)\n$v.setMainOpacity(1)`);
        for (const want of [0.4, 0.7, 1]) {
            expect(await middle()).toEqual(near([want, 0, 0, 1]));
        }
        // A patch without a picture between them starts it afresh.
        bench.painter.show(null);
        await bench.play(`${RED_BACK}$v.setMainOpacity(0.5)`);
        expect(await middle()).toEqual(near([0.5, 0, 0, 1]));
    });

    it('follows a slider at once, held from 0 to 1', async () => {
        const program = await bench.play(
            `${RED_BACK}$v.setMainOpacity($slider('Fade', 0.25, 0, 1))`,
        );
        expect(bench.mainOpacity).toBeUndefined();
        for (const [value, want] of [
            [0.25, 0.25],
            [0.75, 0.75],
            [4, 1],
            [-1, 0],
        ]) {
            program.setSlot(0, value);
            expect(await middle()).toEqual(near([want, 0, 0, 1]));
        }
    });

    it('compiles nothing when it moves', async () => {
        await bench.play(PATCHES['with a main function']);
        await middle();
        const device = await gpuDevice();
        const compiles = [
            vi.spyOn(device, 'createRenderPipelineAsync'),
            vi.spyOn(device, 'createRenderPipeline'),
        ];
        bench.mainOpacity = 0.5;
        await middle();
        for (const compile of compiles) expect(compile).not.toHaveBeenCalled();
    });
});

describe('the main function', () => {
    it('is given the screen of this frame, and what it returns shows', async () => {
        await bench.play(`
back: $v.solid($v.time, 0, 0)
front: $v.solid(0, 0, 1).track({ blend: 'add' })
off$1: $v.solid(1, 1, 1)
$v.setEndOfChainCb((mix) => mix.swiz('grb'))`);
        for (const time of [0.25, 0.75]) {
            expect(await middle(time)).toEqual(near([0, time, 1, 1]));
        }
    });

    it('is given opaque black while every track is muted', async () => {
        await bench.play(
            `_back: $v.solid(1, 0, 0)\n$v.setEndOfChainCb((mix) => mix.swiz('aba'))`,
        );
        expect(await middle()).toEqual([1, 0, 1, 1]);
    });

    it('is laid over black where it is transparent, and clipped', async () => {
        await bench.play(
            `${RED_BACK}$v.setEndOfChainCb((mix) => $v.solid(5, 1, 0, 0.5))`,
        );
        expect(await middle()).toEqual(near([0.5, 0.5, 0, 1]));
    });

    it('reads the names of tracks, and stores frame delays of its own', async () => {
        await bench.play(`
back: $v.solid($v.time, 0, 0)
_low: $v.solid(1, 1, 1)
top$1: $v.solid(0, 0, 1)
$v.setEndOfChainCb((mix) => mix.frameDelay(1).swiz('grb').add(top).add(low))`);
        await middle(0.25);
        expect(await middle(0.5)).toEqual(near([0, 0.25, 1, 1]));
    });

    it('draws at every pixel of a frame that changes size', async () => {
        await bench.play(`
left: $v.solid($v.ramp().range(50, -50), 0, 0)
$v.setEndOfChainCb((mix) => mix.scroll(0, 0))`);
        for (const [width, height] of [
            [16, 16],
            [40, 12],
            [12, 30],
            [16, 16],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(0, 0)).toEqual(RED);
            expect(pixels(1, height - 1)).toEqual(RED);
            expect(pixels(width - 1, height - 1)).toEqual(BLACK);
        }
    });

    it('gives the screen to a preview, on the frame it is drawn', async () => {
        await bench.play(
            `${RED_BACK}$v.setEndOfChainCb((mix) => { mix.preview(); return mix.mult(0) })`,
        );
        expect(await middle()).toEqual(BLACK);
        await vi.waitFor(() => expect(bench.previews).toHaveLength(1));
        expect([...bench.previews[0].frame.data.subarray(0, 4)]).toEqual([
            255, 0, 0, 255,
        ]);
    });

    it('leaves out the tracks when it draws without the screen', async () => {
        const program = await bench.play(
            `${RED_BACK}$v.setEndOfChainCb(() => $v.solid(0, 1, 0))`,
        );
        const drawn = vi.spyOn(program.tracks[0].pass!, 'draw');
        expect(await middle()).toEqual(GREEN);
        expect(drawn).not.toHaveBeenCalled();
    });

    it.each([
        ['', []],
        [
            // A preview reads the screen that the function was to be given.
            'mix.preview();',
            [[255, 0, 0, 255]],
        ],
    ])(
        'leaves the screen as it is when WebGPU rejects it: { %s }',
        async (body, seen) => {
            const { patch, video } = exec(
                `${RED_BACK}$v.setMainOpacity(0.5)\n$v.setEndOfChainCb((mix) => { ${body} return mix.swiz('grb') })`,
            );
            video!.main.pass!.wgsl = 'not wgsl';
            const program = await bench.show(video!);
            bench.mainOpacity = patch.mixer!.video!.mainOpacity;
            expect(program.errors).toHaveLength(1);
            expect(program.errors[0]).toMatch(
                /^\$v\.setEndOfChainCb: \d+:\d+ /,
            );
            expect(program.hasOutput).toBe(true);
            expect(await middle()).toEqual(near([0.5, 0, 0, 1]));
            await vi.waitFor(() =>
                expect(
                    bench.previews.map(({ frame }) => [
                        ...frame.data.subarray(0, 4),
                    ]),
                ).toEqual(seen),
            );
        },
    );
});
