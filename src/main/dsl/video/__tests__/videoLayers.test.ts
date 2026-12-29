/// <reference types="@webgpu/types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintBench } from './gpuPaint';
import { gpuDevice } from './gpuValidation';
import { exec } from './videoExec';

const compiled = (source: string) => exec(source).video!;

let bench: PaintBench;
beforeEach(async () => {
    bench = await PaintBench.create();
});
afterEach(() => {
    bench.painter.destroy();
    vi.restoreAllMocks();
});

/** The middle of the next frame of `source`. */
async function shown(source: string): Promise<number[]> {
    await bench.show(compiled(source));
    return middle();
}
const middle = async () => (await bench.paint())(4, 4);

const RED = [1, 0, 0, 1];
const GREEN = [0, 1, 0, 1];
const BLUE = [0, 0, 1, 1];
const BLACK = [0, 0, 0, 1];

describe('video tracks on the GPU', () => {
    it('lie over one another in line order, lower lines on top', async () => {
        const red = `red: $v.solid(1, 0, 0)`;
        const green = `green: $v.solid(0, 1, 0)`;
        expect(await shown(`${red}\n${green}`)).toEqual(GREEN);
        expect(await shown(`${green}\n${red}`)).toEqual(RED);
    });

    it('cover what is under them by their alpha', async () => {
        const back = `back: $v.solid(0, 0, 1)`;
        const half = `half: $v.solid(1, 1, 1, 0.5)`;
        const [gray] = await shown(half);
        expect(gray).toBeCloseTo(0.5, 2);
        const [r, g, b, a] = await shown(`${back}\n${half}`);
        [r, g, b, a].forEach((v, k) =>
            expect(v).toBeCloseTo([0.5, 0.5, 1, 1][k], 2),
        );
        expect(await shown(`${back}\nclear: $v.solid(1, 1, 1, 0)`)).toEqual(
            BLUE,
        );
        expect(await shown(`${back}\nblack: $v.solid(0, 0, 0)`)).toEqual(BLACK);
    });

    it('clip each picture to 0..1 before it is laid over the others', async () => {
        const [r, g] = await shown(`
back: $v.solid(1, 1, 0)
over: $v.solid(-4, 9, 0, 0.5)`);
        expect(r).toBeCloseTo(0.5, 2);
        expect(g).toBeCloseTo(1, 2);
    });

    it('fill the frame at every pixel, and after it changes size', async () => {
        await bench.show(
            compiled(`
left: $v.solid(1, 0, 0, $v.ramp().range(50, -50))
under: $v.solid(0, 0, 0, 0)`),
        );
        for (const [width, height] of [
            [16, 16],
            [40, 12],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(0, 0)).toEqual(RED);
            expect(pixels(1, height - 1)).toEqual(RED);
            expect(pixels(width - 1, 0)).toEqual(BLACK);
        }
    });

    it('show as many as a patch can have', async () => {
        const tracks = Array.from(
            { length: 64 },
            (_, k) => `t${k}: $v.solid(${k === 63 ? '0, 1, 0' : '1, 0, 0'})`,
        );
        expect(await shown(tracks.join('\n'))).toEqual(GREEN);
        bench.hidden.add('t63');
        expect(await middle()).toEqual(RED);
    });
});

describe('a hidden video track', () => {
    it('shows what is under it, and compiles nothing', async () => {
        expect(
            await shown(`
red: $v.solid(1, 0, 0)
green: $v.solid(0, 1, 0)`),
        ).toEqual(GREEN);
        const compile = vi.spyOn(
            await gpuDevice(),
            'createRenderPipelineAsync',
        );
        bench.hidden.add('green');
        expect(await middle()).toEqual(RED);
        bench.hidden.add('red');
        expect(await middle()).toEqual(BLACK);
        bench.hidden.clear();
        expect(await middle()).toEqual(GREEN);
        expect(compile).not.toHaveBeenCalled();
    });

    it('keeps its frame delays running', async () => {
        await bench.show(
            compiled(`late: $v.solid($v.time, 0, 0).frameDelay(1)`),
        );
        bench.hidden.add('late');
        expect((await bench.paint(8, 8, 0.25))(4, 4)).toEqual(BLACK);
        bench.hidden.clear();
        expect((await bench.paint(8, 8, 0.75))(4, 4)[0]).toBeCloseTo(0.25, 2);
    });

    it('still feeds a preview of its picture', async () => {
        await bench.show(compiled(`pic: $v.solid(1, 0, 0).preview()`));
        bench.hidden.add('pic');
        expect(await middle()).toEqual(BLACK);
        await vi.waitFor(() => expect(bench.previews).toHaveLength(1));
        expect([...bench.previews[0].frame.data.subarray(0, 4)]).toEqual([
            255, 0, 0, 255,
        ]);
    });
});

describe("a picture track's name", () => {
    it('gives its picture of this frame, whichever line it is on', async () => {
        await bench.show(
            compiled(`
front: back.swiz('brg')
back: $v.solid($v.time, 0, 0)
top: front`),
        );
        for (const time of [0.25, 0.75]) {
            const [r, g] = (await bench.paint(8, 8, time))(4, 4);
            expect(r).toBe(0);
            expect(g).toBeCloseTo(time, 2);
        }
    });

    it('gives the light of the track, and how much it covers', async () => {
        const half = `_half: $v.solid(1, 0.5, 0, 0.5)`;
        for (const [read, want] of [
            [`half`, [0.5, 0.25, 0, 1]],
            [`half.a`, [0.5, 0.5, 0.5, 1]],
            [`half.r`, [0.5, 0.5, 0.5, 1]],
            [`$v.solid(0, 0, 1).add(half)`, [0.5, 0.25, 1, 1]],
            [`$v.solid(0, 0, 1).layer(half)`, [0.5, 0.25, 0.5, 1]],
        ] as const) {
            bench.hidden.add('half');
            const seen = await shown(`${half}\nseen: ${read}`);
            seen.forEach((v, k) => expect(v, read).toBeCloseTo(want[k], 2));
        }
    });

    it('gives transparent where the track is', async () => {
        expect(
            await shown(`
clear: $v.solid(1, 1, 1, 0)
seen: $v.solid(0, 1, 0).add(clear)`),
        ).toEqual(GREEN);
    });

    it('is read where a warp or a blur looks, up to the edge of the frame', async () => {
        await bench.show(
            compiled(`
left: $v.solid($v.ramp().range(50, -50), 0, 0)
seen: left.scroll(0.25)`),
        );
        const pixels = await bench.paint(16);
        expect(pixels(0, 4)).toEqual(RED);
        expect(pixels(11, 4)).toEqual(RED);
        expect(pixels(13, 4)).toEqual(BLACK);
        await bench.show(
            compiled(`
top: $v.solid($v.ramp('vertical').range(-50, 50), 0, 0)
seen: top.blur(0.001)`),
        );
        const flat = await bench.paint(16);
        expect(flat(4, 1)[0]).toBeCloseTo(1, 1);
        expect(flat(4, 14)[0]).toBeCloseTo(0, 1);
    });

    it('gives nothing while the track is muted', async () => {
        await bench.show(
            compiled(`
back: $v.solid(0, 1, 0)
front: $v.solid(1, 0, 0).add(back)`),
        );
        expect(await middle()).toEqual([1, 1, 0, 1]);
        bench.muted.add('back');
        expect(await middle()).toEqual(RED);
        bench.muted.clear();
        expect(await middle()).toEqual([1, 1, 0, 1]);
    });

    it('gives its picture while the solo of another hides the track', async () => {
        await bench.show(
            compiled(`
back: $v.solid(0, 1, 0)
shape: $v.solid(1, 1, 1).mult(back)
bass: $saw('c2').amp(back.toCV())`),
        );
        bench.hidden.add('back');
        expect(await middle()).toEqual(GREEN);
        const level = async () => {
            bench.previews.length = 0;
            // Previews draw on every other frame.
            await bench.paint();
            await bench.paint();
            await vi.waitFor(() => expect(bench.previews).toHaveLength(1));
            return [...bench.previews[0].frame.data.subarray(0, 4)];
        };
        expect(await level()).toEqual([0, 255, 0, 255]);
        bench.hidden.add('shape');
        expect(await level()).toEqual([0, 255, 0, 255]);
        bench.muted.add('back');
        expect(await level()).toEqual([0, 0, 0, 0]);
    });

    it('is read by a frame delay that only a preview reads', async () => {
        await bench.show(
            compiled(`
_back: $v.solid(0, 1, 0)
const seen = back.frameDelay(1).preview()`),
        );
        bench.hidden.add('back');
        for (let k = 0; k < 3; k++) await bench.paint();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(2));
        expect([...bench.previews[1].frame.data.subarray(0, 4)]).toEqual([
            0, 255, 0, 255,
        ]);
    });

    it('gives the picture at the new size after the frame changes size', async () => {
        await bench.show(
            compiled(`
right: $v.solid($v.ramp().range(-50, 50), 0, 0)
seen: right`),
        );
        bench.hidden.add('right');
        for (const [width, height] of [
            [16, 16],
            [40, 12],
            [16, 16],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(width - 1, 0)).toEqual(RED);
            expect(pixels(0, height - 1)).toEqual(BLACK);
        }
    });

    it('gives nothing for a track WebGPU rejected', async () => {
        const shader = compiled(`
back: $v.solid(0, 1, 0)
front: $v.solid(1, 0, 0).add(back)`);
        await bench.show(shader);
        expect(await middle()).toEqual([1, 1, 0, 1]);
        shader.tracks[0].pass.wgsl = 'not wgsl';
        await bench.show(shader);
        expect(await middle()).toEqual(RED);
    });
});

it('draws the other tracks without one WebGPU rejected', async () => {
    const shader = compiled(`
red: $v.solid(1, 0, 0)
green: $v.solid(0, 1, 0)`);
    shader.tracks[1].pass.wgsl = 'not wgsl';
    const program = await bench.show(shader);
    expect(program.errors).toHaveLength(1);
    expect(program.errors[0]).toMatch(/^track green: \d+:\d+ /);
    expect(program.hasOutput).toBe(true);
    expect(await middle()).toEqual(RED);
});

it('reads black from a frame delay that a rejected track was to store', async () => {
    const shader = compiled(`
const late = $v.solid(0, 1, 0).frameDelay(1)
a: late.hue(0.1)
b: late`);
    await bench.show(shader);
    await bench.paint();
    expect(await middle()).toEqual(GREEN);

    shader.tracks[0].pass.wgsl = 'not wgsl';
    await bench.show(shader);
    await bench.paint();
    expect(await middle()).toEqual(BLACK);
});

it('mutes a scope with the track that shows it', async () => {
    const device = await gpuDevice();
    const white = device.createTexture({
        format: 'rgba8unorm',
        size: [1, 1],
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
        { texture: white },
        new Uint8Array([255, 255, 255, 255]),
        {},
        [1, 1],
    );
    vi.spyOn(bench.painter.scopes, 'view').mockImplementation(() =>
        white.createView(),
    );
    expect(
        await shown(
            `beam: $v.scopeXY($stereo($sine('c3'), $sine('g3'))).mult($v.solid(1, 0, 0))`,
        ),
    ).toEqual(RED);
    bench.hidden.add('beam');
    expect(await middle()).toEqual(BLACK);
    white.destroy();
});

it('frees the layers when the next patch draws nothing', async () => {
    const made = vi.spyOn(await gpuDevice(), 'createTexture');
    await shown(`red: $v.solid(1, 0, 0)\ngreen: $v.solid(0, 1, 0)`);
    const layers = made.mock.results
        .map(({ value }) => value as GPUTexture)
        .find(({ depthOrArrayLayers }) => depthOrArrayLayers === 2)!;
    const freed = vi.spyOn(layers, 'destroy');
    bench.painter.show(null);
    expect(freed).toHaveBeenCalledTimes(1);
    expect(await middle()).toEqual(BLACK);
    expect(await shown(`green: $v.solid(0, 1, 0)`)).toEqual(GREEN);
});

it('compiles only the track an edit changed', async () => {
    const patch = (hue: number) =>
        compiled(`
back: $v.osc(4)
front: $v.osc(8).hsv(${hue})`);
    await bench.show(patch(0.1));
    const compile = vi.spyOn(await gpuDevice(), 'createRenderPipelineAsync');
    await bench.show(patch(0.2));
    expect(compile).toHaveBeenCalledTimes(1);
});
