import { validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

/** Each track of `source` with the picture it shows in, its group's name and whether it is a group. */
const strips = (source: string) =>
    exec(source).patch.mixer!.video!.strips.map(
        ({ group, isGroup, key, picture }) => [key, picture, group, isGroup],
    );
/** The keys of the tracks of `source`, in the order a frame draws them. */
const drawOrder = (source: string) => {
    const { drawOrder: order, tracks } = exec(source).video!;
    return order.map((index) => tracks[index].key);
};
/** The textures that the pass of the track `key` reads. */
const textures = (source: string, key: string) =>
    exec(source).video!.tracks.find((track) => track.key === key)!.pass
        .textures;
const mix = (index: number) => ({ index, kind: 'group' });

describe('$v.group', () => {
    it.each([
        `dot$shapes: $v.shape(0.1)\nshapes: $v.group()`,
        `shapes: $v.group()\ndot$shapes: $v.shape(0.1)`,
        `const g = $v.group()\nshapes: g\ndot$shapes: $v.shape(0.1)`,
        `const make = () => $v.group()\nshapes: make()\ndot$shapes: $v.shape(0.1)`,
        `shapes: $v.group().track({ blend: 'add' })\ndot$shapes: $v.shape(0.1)`,
        `shapes: 1 > 0 ? $v.group() : $v.osc(5)\ndot$shapes: $v.shape(0.1)`,
    ])('takes the tracks labelled with its name, on any line: %j', (source) => {
        const { patch, video, videoStrips } = exec(source);
        const made = strips(source);
        expect(made).toHaveLength(2);
        expect(made).toContainEqual(['dot', 0, 'shapes', false]);
        expect(made).toContainEqual(['shapes', 0, undefined, true]);
        expect(videoStrips).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ group: 'shapes', key: 'dot' }),
                expect.objectContaining({ isGroup: true, key: 'shapes' }),
            ]),
        );
        expect(
            Object.fromEntries(
                video!.tracks.map(({ group, key }) => [key, group]),
            ),
        ).toEqual({ dot: 0, shapes: undefined });
        expect(drawOrder(source)).toEqual(['dot', 'shapes']);
        expect(textures(source, 'shapes')).toEqual([mix(0)]);
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('nests, and its tracks show in the picture of the outermost', () => {
        const source = `
outer$2: $v.group((mix) => mix.blur())
inner$outer: $v.group()
dot$inner: $v.shape(0.1)
ring$outer: $v.polygon(6, 0.3)
show: $v.src(2)`;
        expect(strips(source)).toEqual([
            ['outer', 2, undefined, true],
            ['inner', 2, 'outer', true],
            ['dot', 2, 'inner', false],
            ['ring', 2, 'outer', false],
            ['show', 0, undefined, false],
        ]);
        expect(drawOrder(source)).toEqual([
            'dot',
            'inner',
            'ring',
            'outer',
            'show',
        ]);
        expect(textures(source, 'inner')).toEqual([mix(1)]);
        expect(textures(source, 'outer')).toEqual([mix(0)]);
    });

    it('can have no tracks, and no label', () => {
        expect(
            textures(
                `shapes: $v.group((mix) => mix.add($v.shape()))`,
                'shapes',
            ),
        ).toEqual([mix(0)]);
        expect(
            strips(`const g = $v.group((mix) => mix.blur())\nback: $v.osc(1)`),
        ).toEqual([['back', 0, undefined, false]]);
    });

    it('makes another group at each call', () => {
        const source = `
const glow = () => $v.group((mix) => mix.bloom())
a: glow()
b: glow()
dot$b: $v.shape(0.1)`;
        expect(textures(source, 'a')).toEqual([mix(0)]);
        expect(textures(source, 'b')).toEqual([mix(1)]);
        expect(exec(source).video!.tracks[2].group).toBe(1);
    });

    it('is read by its name after the tracks in it, as each of them is', () => {
        const source = `
echo: shapes.hue(0.3).add(dot)
shapes: $v.group()
dot$shapes: $v.shape(0.1)`;
        expect(drawOrder(source)).toEqual(['dot', 'shapes', 'echo']);
        expect(textures(source, 'echo')).toEqual([
            { key: 'shapes', kind: 'track' },
            { key: 'dot', kind: 'track' },
        ]);
    });

    it('names what its function makes by its own label', () => {
        const { patch, sliders, video } = exec(`
dot$shapes: $v.shape(0.1)
shapes: $v.group((mix) => {
  mix.preview().toCV().scope()
  return mix.hue($slider('Hue', 0.2, 0, 1)).add(mix.frameDelay()).scale($sine('1hz'))
})`);
        expect(sliders.map(({ label }) => label)).toEqual(['Hue']);
        expect(video!.previews.map(({ pass }) => pass.textures)).toEqual([
            [mix(0)],
            [mix(0)],
        ]);
        expect(video!.tracks[1].pass.delays).toEqual(['shapes/1/1']);
        expect(patch.modules.map(({ id }) => id)).toContain('shapes/$sine-1');
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('counts as one of the 64 tracks', () => {
        const members = (count: number) =>
            Array.from(
                { length: count },
                (_, k) => `t${k}$all: $v.osc(${k + 1})`,
            );
        const patch = (count: number) =>
            ['all: $v.group()', ...members(count)].join('\n');
        expect(strips(patch(63))).toHaveLength(64);
        expect(() => exec(patch(64))).toThrow(
            /: t63 would be video track 65; .* \(line 65\)$/,
        );
    });

    it('counts as a texture of what reads its mix', () => {
        const reading = (groups: number) => `
const mixes = Array.from({ length: ${groups} }, () => {
  let kept = $v.osc(1)
  $v.group((mix) => (kept = mix))
  return kept
})
all: $v.hue(mixes.reduce((a, b) => a.add(b)), 0.1)`;
        expect(textures(reading(16), 'all')).toHaveLength(16);
        expect(() => exec(reading(17))).toThrow(
            /: track all reads 17 textures and can read at most 16: 17 mixed groups$/,
        );
    });

    it('darkens its mix apart from a numbered picture in one pass', () => {
        const { wgsl } = exec(`
dot$shapes: $v.shape(0.1)
shapes$1: $v.group((mix) => mix.mult(0.5).add($v.src(1).mult(0.5)))`).video!
            .tracks[1].pass;
        const made = wgsl.match(/fn video_mult_of_\w+/g)!;
        expect(made.toSorted()).toEqual([
            'fn video_mult_of_a',
            'fn video_mult_of_a_keeping_a',
        ]);
    });
});

describe('what cannot be grouped', () => {
    const SHAPES = `shapes: $v.group()`;

    it.each([
        [
            `const x = 1 > 0 ? $v.osc(1) : $v.group()\npic: x\ndot$pic: $v.shape(0.1)`,
            'track dot cannot play into pic, which is not a group. A group of pictures is a track whose value is $v.group() (line 3)',
        ],
        [
            `const g = $v.group()\na: g\nb: g`,
            'a (line 2) and b (line 3) play the same $v.group(). Give each its own, or read the first by name, as in `b: a`',
        ],
        [
            `const g = $v.group()\na: g\nb: g.track({ zoom: 2 })`,
            'a (line 2) and b (line 3) play the same $v.group(). Give each its own, or read the first by name, as in `b: a`',
        ],
        [
            `x: $v.group(5 as any)`,
            '$v.group: takes a function that processes its mix, as in shapes: $v.group((mix) => mix.bloom()), got 5 (line 1)',
        ],
        [
            `x: $v.group((mix) => { mix.blur() })`,
            '$v.group: the function must return a picture, as in shapes: $v.group((mix) => mix.bloom()), got undefined (line 1)',
        ],
        [
            `back: $v.osc(1)\n$v.setEndOfChainCb((mix) => {\n  $v.group()\n  return mix\n})`,
            '`$v.group` is not allowed in the `$v.setEndOfChainCb` callback. (line 3)',
        ],
        [
            `${SHAPES}\nverb$shapes: $bus((mix) => mix.plate())`,
            'track verb is a bus, and a bus cannot play into a group (line 2)',
        ],
        [
            `${SHAPES}\nconst kit = [$saw(1)]\nkick$shapes: kit[0]`,
            '`kick$shapes`: shapes is a group of pictures, from $v.group(). Only a picture can play into it: a sound plays into a $group() (line 3)',
        ],
        [
            `back: $v.osc(1).blend($v.group() as any, 0.5)`,
            "got what $v.group() gives, which is only for a track's whole value (line 1)",
        ],
        [
            `back: $v.osc(1).track({ zoom: $v.group() as any })`,
            '`zoom` is one value for the whole picture',
        ],
        [`$v.setMainOpacity($v.group() as any)`, '`opacity` is one value'],
        [`back: $v.osc(1).track($v.group() as any)`, 'got what $v.group()'],
        [
            `bass: $saw('c2').amp($v.group() as any)`,
            'A picture is not a signal for sound.',
        ],
    ])('is refused, with its line: %j', (source, message) => {
        expect(() => exec(source)).toThrow(message);
    });
});

describe('a loop through a group', () => {
    const GROUP_READS = 'as a group reads what plays into it';

    it.each([
        [
            `dot$shapes: shapes.hue(0.1)\nshapes$1: $v.group()`,
            `dot (line 1) and shapes (line 2) read each other, ${GROUP_READS}. To build on the previous frame, read $v.src(1) in place of shapes.`,
        ],
        [
            `dot$shapes: shapes.hue(0.1)\nshapes: $v.group()`,
            `dot (line 1) and shapes (line 2) read each other, ${GROUP_READS}. To build on the previous frame, end a label in a number, as in \`shapes$1:\`, read $v.src(1) in place of shapes, and show $v.src(1) in another track.`,
        ],
        [
            `dot$inner: inner.hue(0.1)\ninner$outer: $v.group()\nouter: $v.group()`,
            `dot (line 1) and inner (line 2) read each other, ${GROUP_READS}. To build on the previous frame, add a track that keeps it, as in \`inner_last$1: inner\`, and read $v.src(1) in place of inner.`,
        ],
        [
            `dot$inner: inner.hue(0.1)\ninner$outer: $v.group()\nouter$1: $v.group()`,
            `as in \`inner_last$2: inner\`, and read $v.src(2) in place of inner.`,
        ],
        [
            `dot$inner: outer.hue(0.1)\ninner$outer: $v.group()\nouter$1: $v.group()`,
            `dot (line 1), inner (line 2) and outer (line 3) read each other, ${GROUP_READS}. To build on the previous frame, read $v.src(1) in place of outer.`,
        ],
        // Neither goes through the group, whose number is not theirs.
        ...['g', 'g$1'].map((label) => [
            `a$g: b.hue()\nb$g: a.hue()\n${label}: $v.group()`,
            `a (line 1) and b (line 2) read each other. To build on the previous frame, add a track that keeps it, as in \`a_last$${label === 'g' ? 1 : 2}: a\`, and read`,
        ]),
        [
            `shapes: $v.group((mix) => mix.add(shapes))`,
            'shapes (line 1) reads itself. To build on the previous frame, end a label in a number, as in `shapes$1:`, read',
        ],
        [
            `inner$outer: $v.group((mix) => mix.add(inner))\nouter: $v.group()`,
            'inner (line 1) reads itself. To build on the previous frame, add a track that keeps it, as in `inner_last$1: inner`, and read',
        ],
        [
            `dot$shapes: shapes.frameDelay(2)\nshapes: $v.group()`,
            `dot (line 1) and shapes (line 2) read each other, ${GROUP_READS}.`,
        ],
    ])('is an error that says how to go on: %j', (source, message) => {
        expect(() => exec(source)).toThrow(message);
    });

    it('says no more when no track in it is read by name', () => {
        expect(() =>
            exec(
                `let m = $v.osc(1)\ng: $v.group((mix) => (m = mix))\na$g: m.hue(0.1)`,
            ),
        ).toThrow(
            /: a \(line 3\) reads itself, as a group reads what plays into it\.$/,
        );
    });

    it('can be written with a number and $v.src', () => {
        expect(
            drawOrder(
                `shapes$1: $v.group((mix) => $v.src(1).layer(mix))\ndot$shapes: $v.src(1)`,
            ),
        ).toEqual(['dot', 'shapes']);
    });
});
