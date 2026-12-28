/// <reference types="@webgpu/types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompiledVideoShader } from '../../../../shared/video/videoGraph';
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

const RED = [1, 0, 0, 1];
const BLACK = [0, 0, 0, 1];

describe('painting a picture', () => {
    it('draws the screen, and black for a patch without one', async () => {
        await bench.show(
            compiled(`const v = $v.solid($v.ramp(), 0, 0).out();`),
        );
        const pixels = await bench.paint(64);
        expect(pixels(0, 0)[0]).toBeCloseTo(0.5 / 64, 2);
        expect(pixels(63, 10)[0]).toBeCloseTo(63.5 / 64, 2);

        await bench.show(compiled(`const v = $v.solid(1, 0, 0).preview();`));
        expect((await bench.paint())(4, 4)).toEqual(BLACK);
    });

    it('reads each uniform slot through the number its own pass gives it', async () => {
        const program = await bench.show(
            compiled(`
                const a = $slider('A', 0.25, 0, 1);
                const b = $slider('B', 0.75, 0, 1);
                const c = $slider('C', 0.5, 0, 1);
                const seen = $v.solid(a, b, 0).preview();
                const v = $v.solid(c, b, a).out();
            `),
        );
        const shown = async () => (await bench.paint())(4, 4);
        expect((await shown())[0]).toBeCloseTo(0.5, 2);
        expect((await shown())[1]).toBeCloseTo(0.75, 2);
        expect((await shown())[2]).toBeCloseTo(0.25, 2);
        await vi.waitFor(() => expect(bench.previews).not.toHaveLength(0));
        const { data } = bench.previews[0].frame;
        expect(data[0] / 255).toBeCloseTo(0.25, 2);
        expect(data[1] / 255).toBeCloseTo(0.75, 2);

        program.setSlot(0, 1);
        expect((await shown())[2]).toBe(1);
    });
});

describe('frame delays on the GPU', () => {
    it('hand each frame to the next', async () => {
        await bench.show(
            compiled(`
                const v = $v.solid($v.time, 0, 0).frameDelay(2).out();
            `),
        );
        const shown: number[] = [];
        for (const time of [0.2, 0.4, 0.6, 0.8]) {
            shown.push((await bench.paint(8, 8, time))(4, 4)[0]);
        }
        [0, 0, 0.2, 0.4].forEach((v, k) => expect(shown[k]).toBeCloseTo(v, 2));
    });

    it('keep their picture across an update that still uses their key', async () => {
        await bench.show(
            compiled(
                `const v = $v.feedback((prev) => $v.mix(prev, $v.solid(1, 0, 0), 1)).out();`,
            ),
        );
        await bench.paint();
        await bench.show(
            compiled(`
                const other = $v.feedback((prev) => prev.hue(0.1)).preview();
                const v = $v.feedback((prev) => prev).out();
            `),
        );
        expect((await bench.paint())(4, 4)).toEqual(RED);

        await bench.show(
            compiled(`const w = $v.feedback((prev) => prev).out();`),
        );
        expect((await bench.paint())(4, 4)).toEqual(BLACK);
    });

    it('keep the first frames when a delay grows', async () => {
        const delayed = (frames: number, input = '$v.solid(1, 0, 0)') =>
            compiled(`const v = ${input}.frameDelay(${frames}).out();`);
        await bench.show(delayed(3));
        for (let k = 0; k < 3; k++) await bench.paint();
        await bench.show(delayed(4, '$v.solid(0, 0, 0)'));
        // The fourth frame back is new, so it starts black, then the three
        // kept from before pass through it.
        const shown: number[] = [];
        for (let k = 0; k < 5; k++) shown.push((await bench.paint())(4, 4)[0]);
        expect(shown).toEqual([0, 1, 1, 1, 0]);
    });

    it('keep their picture, rescaled, when the frame changes size', async () => {
        const left = `$v.solid($v.ramp().range(50, -50), 0, 0)`;
        await bench.show(
            compiled(
                `const v = $v.feedback((prev) => $v.mix(prev, ${left}, 1)).out();`,
            ),
        );
        await bench.paint(16, 16);
        await bench.show(
            compiled(`const v = $v.feedback((prev) => prev).out();`),
        );
        for (const [width, height] of [
            [32, 20],
            [12, 40],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(1, 1)).toEqual(RED);
            expect(pixels(1, height - 2)).toEqual(RED);
            expect(pixels(width - 2, 1)).toEqual(BLACK);
        }
    });

    it('store what only a preview reads', async () => {
        await bench.show(
            compiled(`
                const v = $v.solid(1, 0, 0).frameDelay(1).preview();
            `),
        );
        // Previews draw on every other frame.
        for (let k = 0; k < 3; k++) await bench.paint();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(2));
        const [first, second] = bench.previews.map(({ frame }) => frame.data);
        expect([...first.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
        expect([...second.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    });
});

describe('scope trails on the GPU', () => {
    const SAMPLES = 64;
    /** A beam that never fades, held at the point where x and y are 0 V. */
    const scope = (fit: string) =>
        compiled(`
            const v = $v.scopeXY($stereo($sine('440hz'), $sine('330hz')), {
                samples: ${SAMPLES}, persistence: 1, intensity: 1,
                lineWidth: 5, fit: '${fit}',
            }).out();
        `);

    /** Paints a dot at the middle of the frame, then hides the beam for good. */
    async function trail(shader: CompiledVideoShader, size: number) {
        const { painter } = bench;
        await bench.show(shader);
        const now = performance.now();
        painter.audio.push(
            shader.histories.map(({ tap }) => ({
                head: 48_000,
                sampleRate: 48_000,
                samples: new Float32Array(9600),
                tap,
            })),
        );
        painter.audio.advance(now);
        const drawn = await bench.paint(size, size);
        painter.audio.clear();
        return drawn;
    }

    it.each(['stretch', 'cover', 'contain'])(
        'survive a resize with %s',
        async (fit) => {
            const before = await trail(scope(fit), 64);
            expect(before(32, 32)[0]).toBeGreaterThan(0.5);
            expect(before(4, 4)[0]).toBeLessThan(0.1);
            const after = await bench.paint(128, 96);
            expect(after(64, 48)[0]).toBeGreaterThan(0.5);
            expect(after(8, 8)[0]).toBeLessThan(0.1);
        },
    );

    it('survive an update that still draws the scope, and not one that drops it', async () => {
        const shader = scope('stretch');
        await trail(shader, 64);
        await bench.show(shader);
        expect((await bench.paint(64))(32, 32)[0]).toBeGreaterThan(0.5);
        await bench.show(compiled(`const v = $v.solid(0, 0, 0).out();`));
        await bench.show(shader);
        expect((await bench.paint(64))(32, 32)[0]).toBeLessThan(0.1);
    });
});

describe('building a program', () => {
    const patch = (preview: string) =>
        compiled(`
            const seen = ${preview}.preview();
            const v = $v.feedback((prev) => $v.mix(prev, $v.osc(4))).out();
        `);

    it('compiles only the passes an update changed', async () => {
        const compile = vi.spyOn(
            await gpuDevice(),
            'createRenderPipelineAsync',
        );
        await bench.show(patch('$v.osc(2)'));
        expect(compile).toHaveBeenCalledTimes(2);
        await bench.show(patch('$v.osc(2)'));
        expect(compile).toHaveBeenCalledTimes(2);
        await bench.show(patch('$v.osc(3)'));
        expect(compile).toHaveBeenCalledTimes(3);
        await bench.show(patch('$v.osc(3)'));
        expect(compile).toHaveBeenCalledTimes(3);
    });

    it('draws the picture and the other previews without a rejected preview', async () => {
        const shader = compiled(`
            const level = $v.solid(0, 1, 0).toCV();
            const bad = $v.solid(0, 0, 1).preview();
            const good = $v.solid(0, 1, 1).preview();
            const v = $v.solid(1, 0, 0).out();
        `);
        shader.previews[1].pass.wgsl = 'not wgsl';
        const program = await bench.show(shader);
        expect(program.errors).toHaveLength(1);
        expect(program.errors[0]).toMatch(/^a preview: \d+:\d+ /);
        expect((await bench.paint())(4, 4)).toEqual(RED);
        await vi.waitFor(() => expect(bench.previews).toHaveLength(2));
        expect(
            bench.previews
                .map(({ drawnBy, frame }) => ({
                    cv: drawnBy.previews[frame.index].cv?.id,
                    index: frame.index,
                    rgb: [...frame.data.subarray(0, 3)],
                }))
                .toSorted((a, b) => a.index - b.index),
        ).toEqual([
            { cv: '__videoCV_0', index: 0, rgb: [0, 255, 0] },
            { cv: undefined, index: 2, rgb: [0, 255, 255] },
        ]);
    });

    it('draws black for a rejected picture, and still draws its previews', async () => {
        const shader = compiled(`
            const seen = $v.feedback((prev) => $v.solid(0, 1, 1)).preview();
            const v = seen.out();
        `);
        shader.screen!.wgsl = 'not wgsl';
        const program = await bench.show(shader);
        expect(program.hasOutput).toBe(false);
        expect(program.errors[0]).toMatch(/^the picture: \d+:\d+ /);
        expect((await bench.paint())(4, 4)).toEqual(BLACK);
        await vi.waitFor(() => expect(bench.previews).toHaveLength(1));
    });
});
