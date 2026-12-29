import { validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { MAX_PICTURE } from '../../../../shared/video/videoMix';
import { exec } from './videoExec';

/** Each track of `source` with the picture it plays into. */
const pictures = (source: string) =>
    exec(source).video!.tracks.map(({ key, picture }) => [key, picture]);
/** The textures that the pass of each track of `source` reads. */
const textures = (source: string) =>
    exec(source).video!.tracks.map(({ pass }) => pass.textures);
const picture = (number: number) => ({ kind: 'picture', number });

describe('a picture whose label ends in a number', () => {
    it('plays into the picture of that number', () => {
        const source = `
back: $v.osc(1)
loop$1: $v.osc(2)
S_more$1: $v.osc(3)
far$15: $v.osc(4)
screen$0: $v.osc(5)`;
        const expected = [
            ['back', 0],
            ['loop', 1],
            ['more', 1],
            ['far', 15],
            ['screen', 0],
        ];
        expect(pictures(source)).toEqual(expected);
        const { patch } = exec(source);
        expect(
            patch.mixer!.video!.strips.map((strip) => [
                strip.key,
                strip.picture,
            ]),
        ).toEqual(expected);
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('is read by its name as any other', () => {
        expect(textures(`loop$1: $v.osc(2)\nshow: loop.hue(0.1)`)).toEqual([
            [],
            [{ kind: 'track', key: 'loop' }],
        ]);
    });

    it('can be a scope', () => {
        expect(pictures(`beam$1: $v.scopeXY($sine('c3'))`)).toEqual([
            ['beam', 1],
        ]);
    });
});

describe('$v.src', () => {
    it('reads the last frame of a picture, on any line', () => {
        expect(
            textures(`
show: $v.src(1)
loop$1: $v.src(1).scale(1.02).add($v.src(0)).add($v.src(1))`),
        ).toEqual([[picture(1)], [picture(1), picture(0)]]);
    });

    it.each([
        [`$v.src(1)`, 'tex_sampler, vec2f('],
        [`$v.src(1, {})`, 'tex_sampler, vec2f('],
        [`$v.src(1, { edge: 'repeat' })`, 'repeat_sampler, vec2f('],
        [`$v.src(1, { edge: 'mirror' })`, 'tex_sampler, edge_mirror('],
    ])('reads past the frame border as its edge says: %s', (read, edge) => {
        const { wgsl } = exec(`loop$1: ${read}.scroll(0.5)`).video!.tracks[0]
            .pass;
        expect(wgsl).toContain(`textureSampleLevel(tex_0, ${edge}`);
    });

    it('refuses an edge there is not', () => {
        expect(() =>
            exec(`loop$1: $v.src(1, { edge: 'wrap' as any })`),
        ).toThrow(
            /\$v\.src: `edge` must be one of clamp, repeat, mirror, got wrap \(line 1\)/,
        );
    });

    it('never puts tracks in a loop or in another order', () => {
        const { drawOrder } = exec(`
a$1: $v.src(2).hue(0.1)
b$2: $v.src(1).add($v.src(2))`).video!;
        expect(drawOrder).toEqual([0, 1]);
    });

    it('can read the screen it is on', () => {
        expect(textures(`back: $v.src(0).add($v.shape(0.1))`)).toEqual([
            [picture(0)],
        ]);
    });

    it('reads a picture whose only track is muted', () => {
        expect(textures(`_loop$1: $v.osc(1)\nshow: $v.src(1)`)).toEqual([
            [],
            [picture(1)],
        ]);
    });

    it('is a picture for a preview and $v.toCV', () => {
        const { previews } = exec(`
loop$1: $v.osc(1)
const seen = $v.src(1).preview()
bass: $saw('c2').amp($v.src(1).toCV())`).video!;
        expect(previews.map(({ pass }) => pass.textures)).toEqual([
            [picture(1)],
            [picture(1)],
        ]);
    });

    it.each([
        [`$v.src(3)`, /No track plays into picture 3\./],
        [`$v.src(16)`, /whole number from 0 to 15, got 16/],
        [`$v.src(1.5)`, /whole number from 0 to 15, got 1\.5/],
        [`$v.src()`, /needs the number of a picture, 0 to 15/],
    ])('refuses %s where the editor can read it', (read, message) => {
        expect(() => exec(`loop$1: $v.osc(1)\nshow: ${read}`)).toThrow(message);
    });

    it.each([
        [3, /: No track plays into picture 3\. .* \(line 3\)$/],
        [16, /whole number from 0 to 15, got 16 \(line 3\)$/],
        ["'1'", /whole number from 0 to 15, got 1 \(line 3\)$/],
        ['undefined', /needs the number of a picture, 0 to 15/],
        ['back', /got a video signal \(line 3\)$/],
    ])(
        'refuses %s where only a run can read it, and says where',
        (number, message) => {
            expect(() =>
                exec(
                    `back: $v.osc(1)\nconst [v]: any[] = [$v]\nconst read = v.src(${number})\nshow: read.hue(0) as VideoSignal`,
                ),
            ).toThrow(message);
        },
    );

    it('refuses to read a screen that nothing shows on', () => {
        expect(() =>
            exec(
                `loop$1: $v.osc(1)\nconst v: any = $v\nshow$2: v.src(0) as VideoSignal`,
            ),
        ).toThrow(/: Nothing plays into the screen, .* \(line 3\)$/);
    });

    it('counts as one texture for each picture a pass reads', () => {
        const numbers = Array.from({ length: MAX_PICTURE + 1 }, (_, n) => n);
        const labels = numbers.map((n) => `p${n}$${n}: $v.osc(${n})`);
        const all = numbers
            .map((n) => `$v.src(${n})`)
            .reduce((a, b) => `$v.add(${a}, ${b})`);
        const show = (value: string) =>
            exec([...labels, `show: ${value}`].join('\n')).video!.tracks.at(-1);
        expect(show(all)!.pass.textures).toHaveLength(numbers.length);
        expect(() => show(`${all}.add(p1)`)).toThrow(
            /track show reads 17 textures and can read at most 16: 16 finished pictures and 1 track/,
        );
    });
});
