import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Compositor } from '../../../../renderer/video/Compositor';
import { groupStack } from '../../../../renderer/video/stripStates';
import { PaintBench } from './gpuPaint';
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
const CLEAR = [0, 0, 0, 0];

/** The alpha of a picture that covers the left half of the frame. */
const LEFT = `$v.ramp().range(50, -50)`;

/** The middle of the next frame. */
const middle = async () => (await bench.paint())(4, 4);
/** The left and the right side of the next frame. */
const sides = async () => {
    const pixels = await bench.paint();
    return [pixels(1, 4), pixels(6, 4)];
};

/** Every pixel of `source` on its third frame. */
async function painted(source: string): Promise<number[][]> {
    bench.painter.show(null);
    await bench.play(source);
    await bench.paint(16);
    await bench.paint(16);
    const pixels = await bench.paint(16);
    return Array.from({ length: 256 }, (_, k) => pixels(k % 16, k >> 4));
}

const near = (pixels: number[][]) =>
    pixels.map((pixel) => pixel.map((v) => expect.closeTo(v, 2)));

describe('a group of pictures', () => {
    it('lays its tracks over one another in line order, at its own line', async () => {
        const tracks = `
red$pair: $v.solid(1, 0, 0)
back: $v.solid(0, 0, 1)
green$pair: $v.solid(0, 1, 0, ${LEFT})`;
        await bench.play(`${tracks}\npair: $v.group()`);
        expect(await sides()).toEqual([GREEN, RED]);
        await bench.play(`pair: $v.group()\n${tracks}`);
        expect(await sides()).toEqual([BLUE, BLUE]);
    });

    it('is transparent where none of them covers it, and where it has none', async () => {
        const back = `back: $v.solid(0, 0, 1)`;
        await bench.play(
            `${back}\nleft$half: $v.solid(1, 0, 0, ${LEFT})\nhalf: $v.group()`,
        );
        expect(await sides()).toEqual([RED, BLUE]);
        await bench.play(`${back}\nempty: $v.group()`);
        expect(await middle()).toEqual(BLUE);
    });

    it('keeps a blend in it from the tracks under it', async () => {
        await bench.play(`
back: $v.solid(0, 0, 1)
left$pair: $v.solid(0, 1, 0, ${LEFT})
red$pair: $v.solid(1, 0, 0).track({ blend: 'multiply' })
pair: $v.group()`);
        expect(await sides()).toEqual([BLACK, RED]);
    });

    it('mixes with its own options, after its function', async () => {
        await bench.play(`
back: $v.solid(0, 0, 1)
dot$shapes: $v.solid(1, 0, 0)
shapes: $v.group((mix) => mix.swiz('grb')).track({ blend: 'add' })`);
        expect(await middle()).toEqual([0, 1, 1, 1]);
    });

    it('shows its tracks as they show without it, on consecutive lines before it', async () => {
        const tracks = (suffix: string) => `
back: $v.osc(4).hsv(0.6)
disc${suffix}: $v.hsv(0.1).mask($v.shape(0.4)).track({ opacity: 0.7, x: 0.1 })
half${suffix}: $v.solid(0.2, 0.9, 0.4, $v.ramp())`;
        const grouped = await painted(`${tracks('$all')}\nall: $v.group()`);
        expect(grouped).toEqual(near(await painted(tracks(''))));
    });

    it('goes into another group on the same frame', async () => {
        await bench.play(`
back: $v.solid(0, 0, 1)
all: $v.group((mix) => mix.swiz('brg'))
pair$all: $v.group((mix) => mix.swiz('grb'))
dot$pair: $v.solid(1, 0, 0, ${LEFT})`);
        // Red turns green in the inner group, and that blue in the outer.
        expect(await sides()).toEqual([BLUE, BLUE]);
        await bench.play(`
back: $v.solid(1, 0, 0)
all: $v.group((mix) => mix.swiz('brg'))
pair$all: $v.group((mix) => mix.swiz('grb'))
dot$pair: $v.solid(1, 0, 0, ${LEFT})`);
        expect(await sides()).toEqual([BLUE, RED]);
    });
});

describe('what a group makes of its mix', () => {
    const BACK = `back: $v.solid(1, 0, 0)`;

    it.each([
        '.mult(0.5)',
        '.brightness(-0.2)',
        '.color(0.5, 0.5, 0.5)',
        '.procAmp(0.5)',
        '.range(0, 0.5)',
        '.min($v.solid(0.5, 0.5, 0.5))',
        '.scanlines()',
        '.vignette()',
        '.add($v.solid(0, 0, 0.5))',
        '.frameDelay(1)',
        '.hue(0.2)',
    ])('is what it makes of its only track: %s', async (op) => {
        for (const picture of [
            `$v.solid(0.8, 0.6, 0.4)`,
            `$v.solid(0.8, 0.6, 0.4).mask($v.shape(0.4))`,
        ]) {
            const plain = near(await painted(`${BACK}\npic: ${picture}${op}`));
            const inGroup = `${BACK}\npic$one: ${picture}\none: $v.group((mix) => mix${op})`;
            expect(await painted(inGroup), picture).toEqual(plain);
            const byName = `${BACK}\npic$one: ${picture}\none: $v.group()\nseen: one${op}`;
            bench.hidden.add('one');
            expect(await painted(byName), picture).toEqual(plain);
            bench.hidden.clear();
        }
    });

    it('has no dark rim on a soft edge, through a blur and another group', async () => {
        const white = await painted(`
back: $v.solid(1, 1, 1)
disc$glow: $v.solid(1, 1, 1).mask($v.shape(0.4))
glow$all: $v.group((mix) => mix.blur(0.1))
all: $v.group((mix) => mix.frameDelay(1))`);
        expect(white).toEqual(near(white.map(() => [1, 1, 1, 1])));
    });

    it.each([
        `dot$loop: DOT\nloop$1: $v.group((mix) => $v.src(1).mult(0.5).layer(mix))`,
        `old$loop: $v.src(1)\ndot$loop: DOT\nloop$1: $v.group((mix) => mix.mult(0.5))`,
        `old$loop: $v.src(1)\ndot$loop: DOT\nloop: $v.group().track({ opacity: 0.5 })\nkeep$1: loop`,
    ])('fades to nothing in a loop, black too: %s', async (loop) => {
        for (const dot of ['$v.solid(1, 1, 1)', '$v.solid(0, 0, 0)']) {
            await bench.play(
                `${loop.replace('DOT', dot)}\nback: $v.solid(1, 0, 0)\nshow: $v.src(1)`,
            );
            await middle();
            expect(await middle()).not.toEqual(RED);
            bench.muted.add('dot');
            for (let k = 0; k < 12; k++) await middle();
            expect(await middle()).toEqual(RED);
        }
    });
});

describe("a group's name", () => {
    const SOURCE = `
dot$shapes: $v.solid(1, 0, 0)
shapes: $v.group((mix) => mix.swiz('grb')).track({ opacity: 0.5 })
back: $v.solid(0, 0, 1)
echo: $v.solid(0, 0, 0).add(shapes)`;

    it('gives its picture after its options, whatever a solo hides', async () => {
        await bench.play(SOURCE);
        const half = [0, expect.closeTo(0.5, 2), 0, 1];
        expect(await middle()).toEqual(half);
        bench.hidden.add('shapes').add('back');
        expect(await middle()).toEqual(half);
        bench.muted.add('dot');
        expect(await middle()).toEqual(BLACK);
    });

    it('gives nothing while the group is muted, and a track in it still its own', async () => {
        await bench.play(`${SOURCE}.add(dot)`);
        bench.muted.add('shapes');
        expect(await middle()).toEqual(RED);
    });
});

describe('a group that does not show', () => {
    it('keeps the frame delays in it running, and draws no other track of it', async () => {
        const program = await bench.play(`
late$shapes: $v.solid($v.time, 0, 0).frameDelay(1)
dot$shapes: $v.solid(0, 0, 0, 0)
shapes: $v.group()
back: $v.solid(0, 0, 1, 0)`);
        const dot = vi.spyOn(program.tracks[1].pass!, 'draw');
        bench.muted.add('shapes');
        expect((await bench.paint(8, 8, 0.25))(4, 4)).toEqual(BLACK);
        expect(dot).not.toHaveBeenCalled();
        bench.muted.clear();
        const [red] = (await bench.paint(8, 8, 0.75))(4, 4);
        expect(red).toBeCloseTo(0.25, 2);
        expect(dot).toHaveBeenCalledTimes(1);
    });

    it('draws none of its tracks for a function without the mix', async () => {
        const program = await bench.play(
            `dot$shapes: $v.solid(1, 0, 0)\nshapes: $v.group(() => $v.solid(0, 1, 0))`,
        );
        const dot = vi.spyOn(program.tracks[0].pass!, 'draw');
        expect(await middle()).toEqual(GREEN);
        expect(dot).not.toHaveBeenCalled();
    });

    it('leaves the rest when WebGPU rejects its pass', async () => {
        const { patch, video } = exec(
            `back: $v.solid(0, 0, 1)\ndot$shapes: $v.solid(1, 0, 0)\nshapes: $v.group()`,
        );
        video!.tracks[2].pass.wgsl = 'not wgsl';
        const { strips } = patch.mixer!.video!;
        await bench.show(video!, strips);
        expect(await middle()).toEqual(BLUE);

        video!.tracks[0].pass.wgsl = 'not wgsl';
        const program = await bench.show(video!, strips);
        expect(program.hasOutput).toBe(false);
        expect(await middle()).toEqual(BLACK);
    });
});

describe('the mix of a group', () => {
    /** `dot`, red, in a group that shows blue and leaves its mix in `m`. */
    const KEPT = `
let m = $v.osc(1)
dot$shapes: $v.solid(1, 0, 0)
shapes: $v.group((mix) => {
  m = mix
  return $v.solid(0, 0, 1)
})`;
    /** The first pixel of the newest preview. */
    const preview = async () => {
        await vi.waitFor(() => expect(bench.previews).toHaveLength(1));
        const { data } = bench.previews[0].frame;
        return [...data.subarray(0, 4)].map((v) => v / 255);
    };

    it('is drawn for the main function or a preview alone', async () => {
        await bench.play(`${KEPT}\n$v.setEndOfChainCb(() => m)`);
        expect(await middle()).toEqual(RED);
        bench.painter.show(null);
        await bench.play(`${KEPT}\nconst seen = m.preview()`);
        // Previews draw on every other frame.
        expect(await middle()).toEqual(BLUE);
        expect(await middle()).toEqual(BLUE);
        expect(await preview()).toEqual(RED);
    });

    it('is transparent for a preview in a patch without tracks', async () => {
        await bench.show(
            exec(`const g = $v.group((mix) => mix.preview())`).video!,
        );
        await middle();
        expect(await preview()).toEqual(CLEAR);
    });

    it('is laid once for all that read it', async () => {
        const finish = vi.spyOn(Compositor.prototype, 'finish');
        await bench.play(
            `${KEPT}\nother: m.swiz('grb')\n$v.setEndOfChainCb((mix) => mix.add(m))`,
        );
        expect(await middle()).toEqual([1, 1, 0, 1]);
        expect(
            finish.mock.calls.filter(
                ([, , , stack]) => stack === groupStack(0),
            ),
        ).toHaveLength(1);
    });

    it('fills the frame at every size, through an update as well', async () => {
        const patch = (red: number) => `
back: $v.solid(0, 0, 1)
left$half: $v.solid(${red}, 0, 0, ${LEFT})
half: $v.group()`;
        await bench.play(patch(1));
        for (const [width, height] of [
            [16, 16],
            [40, 12],
        ]) {
            const pixels = await bench.paint(width, height);
            expect(pixels(0, height - 1)).toEqual(RED);
            expect(pixels(width - 1, 0)).toEqual(BLUE);
        }
        await bench.play(patch(0));
        const pixels = await bench.paint(40, 12);
        expect(pixels(0, 11)).toEqual(BLACK);
        expect(pixels(39, 0)).toEqual(BLUE);
    });
});
