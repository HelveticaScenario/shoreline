import { describe, expect, it } from 'vitest';
import {
    DEFAULT_LEVELS,
    videoMain,
} from '../../../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../../../shared/video/videoMix';
import { exec } from './videoExec';

/** How a track mixes with no options. */
const PLAIN = { blend: 'normal', isGroup: false, levels: DEFAULT_LEVELS };
/** The strips of the pictures of `source`, lowest first. */
const strips = (source: string) => exec(source).patch.mixer?.video?.strips;
/** The mixer key of each picture `source` draws, lowest first. */
const drawn = (source: string) => exec(source).video!.tracks.map((t) => t.key);

describe("the video mixer's strips", () => {
    it('are the labelled pictures in line order, each at its label, then Main', () => {
        const source = [
            "bass: $saw('c2')",
            '_trail$1: $v.src(1)',
            'S_back: $v.osc(10)',
            'S__big_shape: $v.shape().track({ opacity: 0.5 })',
        ].join('\n');
        const at = (label: string) => ({ offset: source.indexOf(label) });
        expect(exec(source).videoStrips).toMatchObject([
            {
                key: 'trail',
                label: 'trail',
                mute: true,
                picture: 1,
                solo: false,
                sourceLocation: at('_trail'),
            },
            {
                key: 'back',
                label: 'back',
                mute: false,
                picture: 0,
                solo: true,
                sourceLocation: at('S_back'),
            },
            {
                key: 'big_shape',
                label: 'big shape',
                mute: true,
                picture: 0,
                solo: true,
                sourceLocation: at('S__big_shape'),
            },
            videoMain(1),
        ]);
    });

    it('have the blend and levels that the options set, but not what a signal does', () => {
        const [plain, mixed, main] = exec(`
const lfo = $sine('1hz').range(0, 1)
plain: $v.osc(10)
mixed: $v.osc(20).track({ blend: 'screen', opacity: lfo, zoom: 9 })
$v.setMainOpacity(lfo)`).videoStrips;
        expect(plain).toMatchObject(PLAIN);
        const { opacity: _, ...levels } = DEFAULT_LEVELS;
        expect(mixed.blend).toBe('screen');
        expect(mixed.levels).toEqual({ ...levels, zoom: 9 });
        expect(main).toEqual(videoMain());
    });

    it('tell a `.track()` the code does not show from one it does', () => {
        const patch = exec(`
const track = 'track'
plain: $v.osc(10)
own: $v.osc(20).track({ zoom: 2 })
unseen: $v.osc(20)[track]({ zoom: 2 }) as VideoSignal`);
        expect(
            patch.videoStrips.map(({ fromTrack, key }) => [key, fromTrack]),
        ).toEqual([
            ['plain', false],
            ['own', false],
            ['unseen', true],
            [VIDEO_MAIN_KEY, undefined],
        ]);
    });

    it('are none in a patch that only sounds, or only previews', () => {
        expect(exec("bass: $saw('c2')").videoStrips).toEqual([]);
        expect(exec('$v.osc(10).preview()').videoStrips).toEqual([]);
    });
});

describe('a labelled picture', () => {
    it('is a strip of the video mixer, in line order, with its mute and solo', () => {
        expect(
            strips(`
back: $v.osc(10)
_mid: $v.osc(20)
S_front: $v.osc(30)
S__both: $v.osc(40)`),
        ).toEqual([
            { ...PLAIN, key: 'back', mute: false, picture: 0, solo: false },
            { ...PLAIN, key: 'mid', mute: true, picture: 0, solo: false },
            { ...PLAIN, key: 'front', mute: false, picture: 0, solo: true },
            { ...PLAIN, key: 'both', mute: true, picture: 0, solo: true },
        ]);
    });

    it('is drawn by a pass of its own, muted or not', () => {
        const { drawOrder, tracks } = exec(`
back: $v.osc(10)
_front: $v.osc(20)`).video!;
        expect(tracks.map(({ key, pass }) => [key, pass.label])).toEqual([
            ['back', 'track back'],
            ['front', 'track front'],
        ]);
        expect(drawOrder).toEqual([0, 1]);
    });

    it('stays apart from the sound tracks beside it', () => {
        const { patch, video } = exec(`
bass: $saw('c2')
back: $v.osc(10)
lead: $sine('c4')`);
        expect(patch.mixer!.strips.map(({ key }) => key)).toEqual([
            'bass',
            'lead',
        ]);
        expect(patch.mixer!.video!.strips.map(({ key }) => key)).toEqual([
            'back',
        ]);
        expect(video!.tracks).toHaveLength(1);
    });

    it('can be $v.scopeXY or a clip whose sound has a label too', () => {
        expect(
            drawn(`
const clip = $v.video('/clips/loop.mp4')
soundtrack: clip.audio
film: clip
beam: $v.scopeXY($stereo($sine('c3'), $sine('g3')))`),
        ).toEqual(['film', 'beam']);
    });

    it('stores the frame delays it reads, the lowest track first', () => {
        const { delays, tracks } = exec(`
const late = $v.osc(4).frameDelay(1)
back: late.hue(0.1)
front: late.hue(0.2)`).video!;
        expect(tracks.map(({ pass }) => pass.delays)).toEqual([
            ['late/1/1'],
            [],
        ]);
        expect(tracks[1].pass.textures).toEqual([
            { kind: 'delay', key: 'late/1/1' },
        ]);
        expect(delays).toBeNull();
    });
});

describe('$v.scopeXY', () => {
    const SCOPE = `$v.scopeXY($stereo($sine('c3'), $sine('g3')))`;

    it('is only on the tracks that show it, each muted by its own label', () => {
        const source = `const s = ${SCOPE}\n_beam: s.hue(0.2)\nback: $v.osc(4).mult(s)`;
        expect(drawn(source)).toEqual(['beam', 'back']);
        expect(strips(source)!.map(({ mute }) => mute)).toEqual([true, false]);
    });

    it('shows nothing without a label', () => {
        expect(exec(SCOPE).video).toBeNull();
        expect(drawn(`back: $v.osc(4)\n${SCOPE}.hue(0.2)`)).toEqual(['back']);
    });
});

describe("a method of the patch's own with a picture's name", () => {
    it.each([
        `const kit = { drums: { blend: (n) => $saw(n) } }\nx: kit.drums.blend(1)`,
        `const mk = () => ({ layer: (n) => $saw(n) })\nconst v = mk()\nx: v.layer(1)`,
        `const play = (kit) => kit.color(1)\nx: play({ color: (n) => $saw(n) })`,
        `let kit = { add: (p) => $saw(p.toCV()) }\nx: kit.add($v.osc(1))`,
    ])('makes a sound track: %j', (source) => {
        const { mixer } = exec(source).patch;
        expect(mixer!.strips.map(({ key }) => key)).toEqual(['x']);
        expect(mixer).not.toHaveProperty('video');
    });
});

it('leaves out the video strips of a patch without a picture', () => {
    expect(strips(`const v = $v.osc(10).preview()`)).toBeUndefined();
    expect(exec(`bass: $saw('c2')`).patch.mixer).not.toHaveProperty('video');
});

describe("a picture track's name", () => {
    /** Each track of `source` with the tracks it reads by name. */
    const reads = (source: string) =>
        exec(source).video!.tracks.map(({ key, pass }) => [
            key,
            pass.textures.flatMap((resource) =>
                resource.kind === 'track' ? [resource.key] : [],
            ),
        ]);
    /** The keys of the tracks of `source`, in the order a frame draws them. */
    const drawOrder = (source: string) => {
        const { drawOrder: order, tracks } = exec(source).video!;
        return order.map((index) => tracks[index].key);
    };

    it.each([
        ['a chain on it', `front: back.hue(0.1)`],
        ['a $v function', `front: $v.hue(back, 0.1)`],
        ['a track of its own', `front: back`],
        ['a const', `const b = back.hue(0.1)\nfront: b`],
        ['a function', `const f = (p) => p.hue(0.1)\nfront: f(back)`],
        ['a number that a picture takes', `front: $v.shape(0.3).scale(back)`],
        ['two places', `front: back.add(back.hue(0.2))`],
        ['a frame delay', `front: back.frameDelay(2)`],
    ])('reads it in %s, from above or below', (_where, line) => {
        const both = [
            ['back', []],
            ['front', ['back']],
        ];
        expect(reads(`back: $v.osc(10)\n${line}`)).toEqual(both);
        const below = `${line}\nback: $v.osc(10)`;
        expect(reads(below)).toEqual(both.toReversed());
        expect(drawn(below)).toEqual(['front', 'back']);
        expect(drawOrder(below)).toEqual(['back', 'front']);
    });

    it('is drawn before what reads it, through several tracks', () => {
        const source = `
a: b.add(c)
b: d.hue(0.1)
c: $v.osc(4).add(d)
d: $v.osc(1)
e: $v.osc(2)`;
        expect(drawn(source)).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(drawOrder(source)).toEqual(['d', 'b', 'c', 'a', 'e']);
    });

    it('is a picture for a preview and $v.toCV', () => {
        const { previews } = exec(`
const seen = back.preview()
bass: $saw('c2').amp(back.toCV())
back: $v.osc(10)`).video!;
        const back = [{ kind: 'track', key: 'back' }];
        expect(previews.map(({ pass }) => pass.textures)).toEqual([back, back]);
    });

    it('leaves the shader of the track that reads it as it is', () => {
        const front = (back: string) =>
            exec(`back: ${back}\nfront: back.blur()`).video!.tracks[1].pass
                .wgsl;
        expect(front(`$v.osc(1)`)).toBe(front(`$v.noise(4).blur()`));
    });

    it('leaves the other shaders as they are when a line above reads it too', () => {
        const front = (above: string) =>
            exec(`above: ${above}\nfront: $v.osc(2).add(back)\nback: $v.osc(3)`)
                .video!.tracks[1].pass.wgsl;
        expect(front(`$v.osc(1)`)).toBe(front(`back.hue(0.1)`));
    });

    it('has the picture of a clip, and not its sound or position', () => {
        const clip = `clip: $v.video('/clips/loop.mp4')`;
        expect(reads(`${clip}\nfront: clip.hue(0.1)`)).toEqual([
            ['clip', []],
            ['front', ['clip']],
        ]);
        for (const [member, line] of [
            ['audio', `sound: clip.audio`],
            ['_playhead', `bass: $saw('c2').amp(clip._playhead)`],
        ]) {
            expect(() => exec(`${clip}\n${line}`)).toThrow(
                `: The name of a picture's track has no \`${member}\`. Put the video file in a const, label the const to show it, and read \`${member}\` from the const. (line 2)`,
            );
        }
    });
});

describe('tracks that read each other in a loop', () => {
    /** The error for one track, and for several, that `key` can be numbered in. */
    const how = (key: string) =>
        `To build on the previous frame, end a label in a number, as in \`${key}$1:\`, read $v.src(1) in place of ${key}, and show $v.src(1) in another track.`;
    const self = (key: string) => `reads itself. ${how(key)}`;
    const eachOther = (key: string) => `read each other. ${how(key)}`;

    it.each([
        [
            'itself',
            [`back: $v.osc(1)`, `trail: trail.add($v.shape(0.1))`],
            `trail (line 2) ${self('trail')}`,
        ],
        [
            'itself through a frame delay',
            [`a: $v.osc(1).add(a.frameDelay(3))`],
            `a (line 1) ${self('a')}`,
        ],
        [
            'two tracks',
            [`a: $v.osc(1).add(b)`, `c: a`, `b: a.hue(0.1)`],
            `a (line 1) and b (line 3) ${eachOther('a')}`,
        ],
        [
            'two tracks through a frame delay',
            [`a: b.frameDelay(3)`, `b: $v.osc(1).add(a)`],
            `a (line 1) and b (line 2) ${eachOther('a')}`,
        ],
        [
            'three tracks, one below another that only reads them',
            [`x: a.hue(0.2)`, `b: c.hue(0.1)`, `a: b`, `c: $v.osc(1).add(a)`],
            `b (line 2), a (line 3) and c (line 4) ${eachOther('b')}`,
        ],
    ])('are an error that names them: %s', (_which, lines, message) => {
        expect(() => exec(lines.join('\n'))).toThrow(
            `DSL execution error: ${message}`,
        );
    });

    it('are the same error whichever of them stores a shared delay', () => {
        const late = `const late = b.frameDelay(3)`;
        const a = `a: late.hue(0.1)`;
        const b = `b: $v.osc(1).add(late)`;
        expect(() => exec([late, a, b].join('\n'))).toThrow(
            `b (line 3) ${self('b')}`,
        );
        expect(() => exec([late, b, a].join('\n'))).toThrow(
            `b (line 2) ${self('b')}`,
        );
    });

    it('point to the number that one has, or to the first that is free', () => {
        expect(() =>
            exec(`a: b\nb$2: $v.osc(1).add(a)\nc$1: $v.osc(2)`),
        ).toThrow(
            'a (line 1) and b (line 2) read each other. To build on the previous frame, read $v.src(2) in place of b.',
        );
        expect(() =>
            exec(`a: a.hue(0.1)\nb$1: $v.osc(1)\nc$3: $v.osc(2)`),
        ).toThrow('as in `a$2:`, read $v.src(2) in place of a');
    });

    it('can be written with a number and $v.src', () => {
        expect(
            drawn(`a: b.hue(0.1)\nb$1: $v.osc(1).add($v.src(1).hue(0.1))`),
        ).toEqual(['a', 'b']);
    });
});

describe('a picture where it cannot be', () => {
    it.each([
        `bass: $saw(back)`,
        `bass: $saw('c2').amp(back)`,
        `bass: $saw('c2').track({ gain: back })`,
        `bass: $saw('c2').track({ pan: [0, back] })`,
        `bass: $saw('c2').amp($v.osc(10))`,
        `bass: $saw('c2').add(back)`,
        `bass$2: $saw('c2').lpf($v.osc(1))`,
        `bass: $mix([$saw('c2'), back])`,
        `bass: [$saw('c2'), back]`,
        `bass: $saw($c(back, 1))`,
        `bass: $saw($g1(back))`,
        `verb: $bus((mix) => mix.amp(back))`,
        `verb: $bus(() => back)`,
        `const tape = $buffer(back, 1)`,
        `const bent = $phase.bend([0, back])`,
        `$setMainGain(back)`,
    ])('refuses to be a signal for sound, and says where: %s', (line) => {
        expect(() => exec(`back: $v.osc(10)\n${line}`)).toThrow(
            /: A picture is not a signal for sound\. .*\.toCV\(\) \(line 2\)$/,
        );
    });

    it('names the line of the call in a chain over several lines', () => {
        expect(() =>
            exec(`back: $v.osc(10)\nbass: $saw('c2')\n  .lpf(1)\n  .amp(back)`),
        ).toThrow(/\.toCV\(\) \(line 4\)$/);
    });

    it('is blamed before the label of the sound it is given to', () => {
        expect(() =>
            exec(`back: $v.osc(10)\nkick: $saw(1)\nbass$2m: kick.add(back)`),
        ).toThrow(/: A picture is not a signal for sound\. .* \(line 3\)$/);
    });

    it('refuses $trackTap, and names the track to read', () => {
        expect(() =>
            exec(
                `far_back: $v.osc(10)\nbass: $saw('c2').amp($trackTap('far back'))`,
            ),
        ).toThrow(
            '$trackTap: "far back" is a picture. Read it by its name: far_back (line 2)',
        );
    });

    it('refuses a picture the label does not show to be one', () => {
        expect(() => exec(`let v = $v.osc(10)\npic: v`)).toThrow(
            /This track's value can be a picture, but the patch can't tell/,
        );
    });

    it('refuses a value that only claims to be a picture', () => {
        expect(() => exec(`pic: $saw('c2') as unknown as VideoSignal`)).toThrow(
            /This track is written as a picture, but its value is not one\./,
        );
    });

    it('refuses a name that a sound has', () => {
        expect(() => exec(`a: $saw('c2')\na: $v.osc(10)`)).toThrow(
            /already a track named a/,
        );
    });
});

describe('the limits of video tracks', () => {
    const tracks = (count: number) =>
        Array.from({ length: count }, (_, k) => `t${k}: $v.osc(${k + 1})`);

    it('refuses the 65th, naming its line', () => {
        expect(strips(tracks(64).join('\n'))).toHaveLength(64);
        expect(() => exec(tracks(65).join('\n'))).toThrow(
            /: t64 would be video track 65; a patch can have at most 64 \(line 65\)$/,
        );
    });

    it('hold for each track on its own, and name it', () => {
        const delayed = (name: string, count: number) =>
            `${name}: Array.from({ length: ${count} }, (_, k) => $v.osc(k).frameDelay()).reduce((a, b) => $v.mix(a, b), $v.osc(4))`;
        const { tracks: made } = exec(
            `${delayed('a', 7)}\n${delayed('b', 7)}`,
        ).video!;
        expect(made.map(({ pass }) => pass.delays.length)).toEqual([7, 7]);
        expect(() => exec(`${delayed('a', 2)}\n${delayed('b', 8)}`)).toThrow(
            /: track b stores 8 frames and can store at most 7;/,
        );
        expect(() => exec(`c: $v.osc(4).blur().blur().blur()`)).toThrow(
            /: track c costs \d+ evaluations per pixel/,
        );
    });
});
