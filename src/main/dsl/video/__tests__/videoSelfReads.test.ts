/// <reference types="@webgpu/types" />
import type { VideoLevels } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LEVELS } from '../../../../shared/video/__tests__/stripState';
import { type Pixels, PaintBench } from './gpuPaint';
import { gpuDevice } from './gpuValidation';
import { exec } from './videoExec';

/** What each track reads by name or as a group, in the order it binds them. */
const reads = (source: string) =>
    Object.fromEntries(
        exec(source).video!.tracks.map(({ key, pass }) => [
            key,
            pass.textures.map((texture) =>
                'key' in texture
                    ? `${texture.kind} ${texture.key}`
                    : texture.kind,
            ),
        ]),
    );
const drawOrder = (source: string) => {
    const { drawOrder: order, tracks } = exec(source).video!;
    return order.map((index) => tracks[index].key);
};

describe('which frame a name is of', () => {
    it.each([
        [
            'its own is of the last, before its options',
            `back: $v.osc(1)\ntrail: trail.add($v.shape(0.1))`,
            { back: [], trail: ['own trail'] },
        ],
        [
            'its own is of the last through a const and a frame delay',
            `const late = a.frameDelay(2)\na: $v.osc(1).add(late).hue(0.1)`,
            { a: ['own a', 'delay late/1/1@a', 'delay late/1/2@a'] },
        ],
        [
            'each of two trails stores a delay of the names of both for itself',
            `const late = a.add(b).frameDelay()
a: late.add(a)
b: late.add(b)
c: late`,
            {
                a: ['own a', 'last b', 'delay late/1/1@a'],
                b: ['track a', 'own b', 'delay late/1/1@b'],
                c: ['track a', 'track b', 'delay late/1/1'],
            },
        ],
        [
            'a track above a loop changes nothing in a delay the loop reads',
            `const late = a.frameDelay()
x: late
a: $v.osc(1).add(late)`,
            {
                a: ['own a', 'delay late/1/1@a'],
                x: ['track a', 'delay late/1/1'],
            },
        ],
        [
            'each track of a loop stores a delay of a name in it for itself',
            `const late = a.frameDelay()
a: $v.osc(1).add(b)
b: late
c: late`,
            {
                a: ['last b'],
                b: ['track a', 'delay late/1/1@b'],
                c: ['track a', 'delay late/1/1'],
            },
        ],
        [
            'a delay of other pictures is stored once',
            `const late = back.frameDelay()
back: $v.osc(1)
a: a.add(late)
b: b.add(late)`,
            {
                a: ['own a', 'track back', 'delay late/1/1'],
                b: ['own b', 'delay late/1/1'],
                back: [],
            },
        ],
        [
            'in a loop, one above is of this frame and one below of the last',
            `a: $v.osc(1).add(b)\nc: a\nb: a.hue(0.1)`,
            { a: ['last b'], b: ['track a'], c: ['track a'] },
        ],
        [
            'in a loop of three, only one is of the last frame',
            `x: a.hue(0.2)\nb: c.hue(0.1)\na: b\nc: $v.osc(1).add(a)`,
            { a: ['track b'], b: ['last c'], c: ['track a'], x: ['track a'] },
        ],
        [
            'out of a loop, one below is of this frame',
            `x: a.add(y)\na: a.add(y)\ny: $v.osc(1)`,
            { a: ['own a', 'track y'], x: ['track a', 'track y'], y: [] },
        ],
        [
            'a group above its tracks reads them on this frame',
            `shapes: $v.group()\ndot$shapes: shapes.hue(0.1)`,
            { dot: ['last shapes'], shapes: ['group'] },
        ],
        [
            'a group below its tracks reads them on this frame',
            `dot$shapes: shapes.hue(0.1)\nshapes: $v.group()`,
            { dot: ['last shapes'], shapes: ['group'] },
        ],
        [
            'a group counts as below all its tracks',
            `shapes: $v.group()\nx: shapes.hue(0.1)\ndot$shapes: x.hue(0.1)`,
            { dot: ['track x'], shapes: ['group'], x: ['last shapes'] },
        ],
        [
            'a group that leaves out its mix counts as below its tracks',
            `shapes: $v.group(() => $v.osc(1).add(x))
x: shapes.hue(0.1)
dot$shapes: x`,
            { dot: ['track x'], shapes: ['track x'], x: ['last shapes'] },
        ],
        [
            'a group in another is of the last frame in the tracks of both',
            `outer: $v.group()\ninner$outer: $v.group()\ndot$inner: outer.add(inner)`,
            {
                dot: ['last outer', 'last inner'],
                inner: ['group'],
                outer: ['group'],
            },
        ],
        [
            'a group reads itself as any track does',
            `shapes: $v.group((mix) => shapes.scale(1.01).layer(mix))`,
            { shapes: ['own shapes', 'group'] },
        ],
    ])('%s', (_what, source, want) => {
        const seen = reads(source);
        expect(
            Object.fromEntries(
                Object.entries(seen).map(([key, read]) => [
                    key,
                    read.toSorted(),
                ]),
            ),
        ).toEqual(
            Object.fromEntries(
                Object.entries(want).map(([key, read]) => [
                    key,
                    read.toSorted(),
                ]),
            ),
        );
        // Each track comes after those it reads on this frame.
        const order = drawOrder(source);
        for (const [key, read] of Object.entries(seen)) {
            for (const name of read) {
                const [kind, other] = name.split(' ');
                if (kind !== 'track') continue;
                expect(order.indexOf(other)).toBeLessThan(order.indexOf(key));
            }
        }
    });

    it('is its own in a frame delay that a track above reads too', () => {
        const late = `const late = b.frameDelay()`;
        const a = `a: late.hue(0.1)`;
        const b = `b: $v.osc(1).add(late)`;
        for (const lines of [
            [late, b, a],
            [late, a, b],
        ]) {
            expect(reads(lines.join('\n'))).toEqual({
                a: ['delay late/1/1', 'track b'],
                b: ['delay late/1/1@b', 'own b'],
            });
        }
    });

    it('is the last one in a preview and a $v.toCV of its own line', () => {
        const { previews } = exec(`
            trail: trail.mult(trail.toCV()).add($v.shape(0.1)).preview()
            const seen = trail.preview()`).video!;
        expect(previews.map(({ pass }) => pass.textures)).toEqual([
            [{ key: 'trail', kind: 'own' }],
            [{ key: 'trail', kind: 'own' }],
            [{ key: 'trail', kind: 'track' }],
        ]);
    });

    it('is the last one in a frame delay that only a $v.toCV of its line reads', () => {
        const { delays, previews } = exec(`
            const late = trail.frameDelay()
            trail: trail.mult(late.toCV()).add($v.shape(0.1))
            const seen = late.preview()`).video!;
        expect(delays!.delays).toEqual(['late/1/1@trail', 'late/1/1']);
        expect(delays!.textures).toEqual([
            { key: 'trail', kind: 'own' },
            { key: 'trail', kind: 'track' },
        ]);
        expect(previews.map(({ pass }) => pass.textures)).toEqual([
            [{ key: 'late/1/1@trail', kind: 'delay' }],
            [{ key: 'late/1/1', kind: 'delay' }],
        ]);
    });

    it('is no error in a group that leaves out its mix, in any order', () => {
        const lines = [
            'a$g: m.hue(0.1)',
            'g$outer: $v.group(() => $v.osc(1))',
            'outer: o',
        ];
        for (const order of [
            [0, 1, 2],
            [1, 0, 2],
            [2, 0, 1],
        ]) {
            const tracks = order.map((k) => lines[k]);
            expect(() =>
                exec(
                    `let m = $v.osc(1)
const o = $v.group((mix) => (m = mix))
${tracks.join('\n')}`,
                ),
            ).not.toThrow();
        }
    });

    it('counts each store of a frame delay toward the most of a pass', () => {
        expect(() =>
            exec(
                `const late = a.add(b).frameDelay(5)
a: a.mult(late.toCV())
b: b.mult(late.toCV())`,
            ),
        ).toThrow(
            /a delay outside any track stores 10 frames and can store at most \d+; .* \(line 1\)$/,
        );
    });

    it('is an error only for the mix of a group that plays into itself', () => {
        expect(() =>
            exec(
                `let m = $v.osc(1)\ng: $v.group((mix) => (m = mix))\na$g: m.hue(0.1)`,
            ),
        ).toThrow(
            /: a \(line 3\) reads itself in the mix of a group\. To build on the last frame, read the group by the name of its track\.$/,
        );
    });
});

describe('a painted loop of names', () => {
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

    const middle = async (time = 0) => (await bench.paint(8, 8, time))(4, 4);
    const reds = async (count: number) => {
        const seen: number[] = [];
        for (let k = 0; k < count; k++) seen.push((await middle())[0]);
        return seen;
    };
    const expectClose = (seen: number[], want: number[]) =>
        want.forEach((value, k) => expect(seen[k]).toBeCloseTo(value, 2));
    const grid = (pixels: Pixels, size: number) =>
        Array.from({ length: size * size }, (_, k) =>
            pixels(k % size, Math.floor(k / size)),
        ).flat();
    function move(key: string, levels: VideoLevels) {
        bench.strips = bench.strips.map((strip) =>
            strip.key === key
                ? { ...strip, levels: { ...DEFAULT_LEVELS, ...levels } }
                : strip,
        );
    }

    /** Adds a fifth of red on every frame. */
    const STEP = `trail: trail.add($v.solid(0.2, 0, 0))`;

    it('starts empty and builds on its last frame', async () => {
        await bench.play(STEP);
        expectClose(await reds(6), [0.2, 0.4, 0.6, 0.8, 1, 1]);
    });

    it('looks as a numbered picture that reads itself does', async () => {
        const back = `back: $v.solid(0, 0, 0.5)`;
        const step = (last: string) =>
            `${last}.scale(1.1).rotate(0.03).mult(0.9).layer($v.hsv(0.1).mask($v.shape(0.2, 0.1)).scroll($v.time.mult(0.05)))`;
        const frames: number[][] = [];
        for (const source of [
            `${back}\ntrail: ${step('trail')}`,
            `${back}\ntrail$1: ${step('$v.src(1)')}\nshow: $v.src(1)`,
        ]) {
            await bench.play(source);
            const delay = source.includes('$1') ? 1 : 0;
            for (let k = 0; k < 12 + delay; k++) {
                const pixels = await bench.paint(24, 24, k);
                if (k >= delay) frames.push(grid(pixels, 24));
            }
        }
        const [names, numbers] = [frames.slice(0, 12), frames.slice(12)];
        names.forEach((pixels, k) =>
            pixels.forEach((value, at) =>
                expect(Math.abs(value - numbers[k][at])).toBeLessThan(0.02),
            ),
        );
        // The trail is there, and the picture under it shows around it.
        expect(names[11]).not.toEqual(names[0]);
    });

    it('fades to nothing, not to black', async () => {
        await bench.play(`back: $v.solid(0, 0, 1)\ntrail: $v.solid(1, 0, 0)`);
        expect(await middle()).toEqual([1, 0, 0, 1]);
        await bench.play(
            `back: $v.solid(0, 0, 1)\ntrail: trail.mult(0.5).layer($v.solid(1, 0, 0, 0))`,
        );
        for (let k = 0; k < 12; k++) await middle();
        const [r, , b] = await middle();
        expect(r).toBeCloseTo(0, 2);
        expect(b).toBeCloseTo(1, 2);
    });

    it('is dimmed as a whole by its fader, and not by the frame', async () => {
        await bench.play(`${STEP}.track({ opacity: 0.5 })`);
        expectClose(await reds(6), [0.1, 0.2, 0.3, 0.4, 0.5, 0.5]);
        move('trail', { opacity: 1 });
        await reds(2);
        expectClose(await reds(1), [1]);
    });

    it('is placed once by its knobs', async () => {
        await bench.play(
            `trail: trail.layer($v.solid(1, 0, 0)).track({ x: 0.25, zoom: 0.5 })`,
        );
        for (let k = 0; k < 4; k++) await bench.paint(16);
        const pixels = await bench.paint(16);
        expect(pixels(10, 8)[0]).toBe(1);
        expect(pixels(4, 8)[0]).toBe(0);
    });

    it('goes on while it is muted, soloed out or faded out', async () => {
        await bench.play(STEP);
        await middle();
        bench.muted.add('trail');
        expectClose(await reds(1), [0]);
        bench.muted.clear();
        expectClose(await reds(1), [0.6]);
        bench.hidden.add('trail');
        expectClose(await reds(1), [0]);
        bench.hidden.clear();
        expectClose(await reds(1), [1]);
    });

    it('keeps its picture through an update that changes it', async () => {
        await bench.play(STEP);
        await reds(3);
        await bench.play(
            `back: $v.solid(0, 0, 0)\ntrail: trail.add($v.solid(0.1, 0, 0))`,
        );
        expectClose(await reds(1), [0.7]);
    });

    it('keeps its picture at another size', async () => {
        await bench.play(STEP);
        await reds(3);
        const pixels = await bench.paint(12, 6);
        expect(pixels(6, 3)[0]).toBeCloseTo(0.8, 2);
    });

    it('holds each channel from 0 to 1', async () => {
        await bench.play(`trail: trail.add($v.solid(0.5, 0, 0))`);
        await reds(10);
        await bench.play(`trail: trail.add($v.solid(-0.25, 0, 0))`);
        expectClose(await reds(2), [0.75, 0.5]);
    });

    it('gives other tracks the picture of this frame', async () => {
        await bench.play(`seen: trail.mult(1)\n${STEP}.track({ opacity: 0 })`);
        expectClose(await reds(3), [0, 0, 0]);
        await bench.play(`${STEP}.track({ opacity: 0 })
seen: trail`);
        move('trail', { opacity: 1 });
        await reds(1);
        expectClose(await reds(1), [1]);
    });

    it('gives a preview of its own line what it draws, though it is muted', async () => {
        await bench.play(`_${STEP}.preview()`);
        for (let k = 0; k < 6; k++) await middle();
        await vi.waitFor(() => expect(bench.previews).toHaveLength(3));
        const seen = bench.previews.map(({ frame }) => frame.data[0] / 255);
        expectClose(seen, [0.2, 0.6, 1]);
    });

    it('goes through two tracks, one of them a frame late', async () => {
        // Each frame, `a` is `b` of the last one with 0.1 added, and `b` doubles it.
        await bench.play(`a: b.add($v.solid(0.1, 0, 0))\nb: a.color(2, 1, 1)`);
        expectClose(await reds(4), [0.2, 0.6, 1, 1]);
    });

    it('is emptied by muting either of two tracks, and starts again', async () => {
        const source = `a: b.add($v.solid(0.2, 0, 0))\nb: a.mult(1).layer($v.solid(0, 0, 0, 0))`;
        for (const key of ['a', 'b']) {
            await bench.play(source);
            bench.muted.clear();
            await reds(3);
            bench.muted.add(key);
            await reds(2);
            bench.muted.clear();
            const [first] = await reds(1);
            expect(first, key).toBeCloseTo(0.2, 2);
            bench.painter.show(null);
        }
    });

    it('goes on in two tracks that a solo hides', async () => {
        await bench.play(
            `a: b.add($v.solid(0.2, 0, 0))\nb: a.hue(0)\nc: $v.solid(0, 0, 0)`,
        );
        await reds(1);
        for (const key of ['a', 'b']) bench.hidden.add(key);
        await reds(2);
        bench.hidden.clear();
        bench.hidden.add('c');
        expectClose(await reds(1), [0.8]);
    });

    it('goes on when its lines change places', async () => {
        const a = `a: b.add($v.solid(0.1, 0, 0))`;
        const b = `b: a.add($v.solid(0.1, 0, 0))`;
        await bench.play(`${a}\n${b}`);
        expectClose(await reds(2), [0.2, 0.4]);
        // The last picture of a, 0.3, goes on through b and then a.
        await bench.play(`${b}\n${a}`);
        await bench.play(`${b}\n${a}\n`);
        expectClose(await reds(2), [0.5, 0.7]);
        await bench.play(`${a}\n${b}`);
        const pixels = await bench.paint(12, 6);
        // The last picture of b was 0.6.
        expect(pixels(6, 3)[0]).toBeCloseTo(0.8, 2);
    });

    it('goes on through a frame delay when its lines change places', async () => {
        const a = `a: b.frameDelay().add($v.solid(0.1, 0, 0))`;
        const b = `b: a.hue(0)`;
        await bench.play(`${a}\n${b}`);
        expectClose(await reds(6), [0.1, 0.1, 0.2, 0.2, 0.3, 0.3]);
        await bench.play(`${b}\n${a}`);
        const swapped = await reds(4);
        await bench.play(`${a}\n${b}`);
        for (const [k, red] of [...swapped, ...(await reds(2))].entries()) {
            // An update moves the loop by a frame at most.
            expect(red).toBeGreaterThan(0.25 + 0.05 * k);
        }
    });

    it('starts empty from a name that the last frame did not give', async () => {
        await bench.play(`x: $v.solid(1, 0, 0)\ny: x.mult(1)`);
        await reds(2);
        await bench.play(
            `a: $v.solid(0, 0, 0)\nb: $v.solid(0, 1, 0)\n_c: b.mult(1)`,
        );
        await reds(4);
        await bench.play(
            `a: b.mult(1)\nb: a.mult(1).layer($v.solid(0, 0, 0, 0))`,
        );
        expectClose(await reds(3), [0, 0, 0]);
    });

    it.each([
        ['a preview', 'const seen = $v.osc(3).preview()'],
        ['a sound that a picture drives', 'bass: $saw($v.osc(3).toCV())'],
    ])('starts empty after a patch with only %s', async (_, between) => {
        await bench.play(`a: $v.solid(1, 0, 0)\nb: a.hue(0)`);
        await reds(2);
        await bench.show(exec(between).video!);
        await reds(1);
        await bench.play(
            `b: a.mult(1)\na: b.add($v.solid(0.2, 0, 0)).layer($v.solid(0, 0, 0, 0))`,
        );
        expectClose(await reds(3), [0.2, 0.4, 0.6]);
    });

    it('fades a track out as it darkens it, not one that only reads it', async () => {
        const back = `back: $v.solid(0, 0, 1)`;
        const dark = `seen: a.mult(0.5)`;
        const red = `a: $v.solid(1, 0, 0).hue(b.b)`;
        const late = `const late = a.frameDelay()`;
        const darkLate = `seen: late.mult(0.5)`;
        for (const key of ['a', 'b']) bench.hidden.add(key);
        for (const [loop, blue, seen = dark] of [
            // The picture of a covers the frame in each, whatever feeds it.
            [`a: $v.solid(1, 0, 0)`, 0],
            [`a: $v.solid(1, 0, 0).hue(a.b)`, 0],
            [`a: $v.solid(1, 0, 0).hue(b.b)\nb: a.blur()`, 0],
            [`a: $v.solid(1, 0, 0).hue(b.b)\nb: a.blur().hue(b.b)`, 0],
            [`b: a.blur()\na: $v.solid(1, 0, 0).hue(b.b)`, 0],
            [`${red}\nb: late.blur()`, 0, darkLate],
            [`b: late.blur()\n${red}`, 0, darkLate],
            [`${red}\nb: late.add(a).blur()`, 0, darkLate],
            [`${red}\nb: late.frameDelay().blur()`, 0, darkLate],
            // It is drawn from its last frame here, which can fade.
            [`a: a.layer($v.solid(1, 0, 0))`, 0.5],
        ] as const) {
            // Above the loop too, where it is the first to read a frame delay.
            for (const lines of [
                [loop, back, seen],
                [back, seen, loop],
            ]) {
                const patch = [late, ...lines].join('\n');
                await bench.play(patch);
                await reds(4);
                const [r, , b] = await middle();
                expect(r, patch).toBeCloseTo(0.5, 2);
                expect(b, patch).toBeCloseTo(blue, 2);
            }
        }
    });

    it.each([
        [
            'its own transparency',
            `trail: $v.hsv(0).mask(trail.mult(0.8).a.max(DOT))`,
        ],
        [
            'the transparency of one below',
            `a: $v.hsv(0).mask(b.mult(0.8).a.max(DOT))\nb: a.hue(0)`,
        ],
        [
            'the transparency of one that darkens',
            `a: $v.hsv(0).mask(b.a.max(DOT))\nb: a.mult(0.8)`,
        ],
    ])('fades to nothing through %s', async (_, loop) => {
        const play = (dot: number) =>
            bench.play(
                `back: $v.solid(0, 0, 1)\n${loop.replace('DOT', `$v.solid(${dot}, ${dot}, ${dot})`)}`,
            );
        await play(1);
        expect((await middle())[0]).toBeGreaterThan(0.7);
        await play(0);
        await reds(30);
        const [r, , b] = await middle();
        expect(r).toBeCloseTo(0, 1);
        expect(b).toBeCloseTo(1, 1);
    });

    it('goes through a group and a track in it', async () => {
        await bench.play(
            `shapes: $v.group()\ndot$shapes: shapes.add($v.solid(0.2, 0, 0))`,
        );
        expectClose(await reds(4), [0.2, 0.4, 0.6, 0.8]);
    });

    it('is transparent when WebGPU rejects one of its tracks', async () => {
        const { video } = exec(
            `a: b.add($v.solid(0.2, 0, 0))\nb: a.add($v.solid(0.2, 0, 0))`,
        );
        video!.tracks[1].pass.wgsl = 'not wgsl';
        const program = await bench.show(video!);
        expect(program.errors[0]).toMatch(/^track b: /);
        expectClose(await reds(3), [0.2, 0.2, 0.2]);
    });

    it('keeps no frame of a track that no loop reads', async () => {
        const made = vi.spyOn(await gpuDevice(), 'createTexture');
        const frames = () =>
            made.mock.calls.filter(([{ format }]) => format === 'rgba16float')
                .length;
        await bench.play(`a: $v.osc(1)\nb: a.hue(0.1)`);
        await middle();
        const plain = frames();
        await bench.play(`a: $v.osc(1).add(a)\nb: a.hue(0.1)`);
        await middle();
        // Its picture of the last frame, and room for this one.
        expect(frames() - plain).toBeLessThanOrEqual(4);
        expect(bench.painter.program!.keptFrames).toEqual(['own:a']);
    });
});
