import { validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LEVELS } from '../../../../shared/video/__tests__/stripState';
import { VIDEO_BLENDS, VIDEO_LEVELS } from '../../../../shared/video/videoMix';
import { exec } from './videoExec';

/** What the engine and the shaders are told of the first track of `source`. */
function firstTrack(source: string) {
    const { patch, video } = exec(source);
    const { blend, levels } = patch.mixer!.video!.strips[0];
    const { signals } = video!.tracks[0];
    return { blend, levels, patch, signals, video: video! };
}

/** What running `source` throws, without where. */
function errorOf(source: string): string {
    try {
        exec(source);
    } catch (error) {
        return String(error).replace(/^.*DSL execution error: (?:\w+: )?/, '');
    }
    return 'no error';
}

describe('the .track() of a picture', () => {
    it.each([`pic: $v.osc(4)`, `pic: $v.osc(4).track()`])(
        'leaves out options that show the picture as it is: %s',
        (source) => {
            const { blend, levels, signals } = firstTrack(source);
            expect(blend).toBe('normal');
            expect(levels).toEqual(DEFAULT_LEVELS);
            expect(signals).toEqual({});
        },
    );

    it('gives the engine numbers as they are written, past the range too', () => {
        const { blend, levels, signals, video } = firstTrack(
            `pic: $v.osc(4).track({ opacity: 3, blend: 'softLight', x: -2, zoom: 9, hue: 1.25 })`,
        );
        expect(blend).toBe('softLight');
        expect(levels).toEqual({
            ...DEFAULT_LEVELS,
            hue: 1.25,
            opacity: 3,
            x: -2,
            zoom: 9,
        });
        expect(signals).toEqual({});
        expect(video.uniforms).toEqual([]);
    });

    it('takes an option that is undefined as left out', () => {
        const { blend, levels } = firstTrack(
            `pic: $v.osc(4).track({ opacity: undefined, blend: undefined })`,
        );
        expect(blend).toBe('normal');
        expect(levels).toEqual(DEFAULT_LEVELS);
    });

    it('follows a signal through a tap, summed to one lane', () => {
        const { levels, patch, signals, video } = firstTrack(
            `pic: $v.osc(4).track({ opacity: $sine(['c-3', 'e-3']).range(0, 1), x: 0.5 })`,
        );
        const { opacity: _, ...others } = DEFAULT_LEVELS;
        expect(levels).toEqual({ ...others, x: 0.5 });
        expect(video.uniforms).toEqual([
            { kind: 'tap', slot: 0, tap: 0, value: 0 },
        ]);
        expect(signals).toEqual({ opacity: { kind: 'uniform', slot: 0 } });
        const taps = patch.modules.filter(
            ({ moduleType }) => moduleType === '_videoTap',
        );
        expect(taps).toHaveLength(1);
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('follows a slider without a tap, and starts at its value', () => {
        const { levels, patch, signals, video } = firstTrack(
            `pic: $v.osc(4).track({ zoom: $slider('Zoom', 1.5, 0, 4) })`,
        );
        expect(levels).not.toHaveProperty('zoom');
        expect(signals).toEqual({ zoom: { kind: 'uniform', slot: 0 } });
        expect(video.uniforms).toMatchObject([
            { kind: 'control', slot: 0, value: 1.5 },
        ]);
        expect(
            patch.modules.filter(
                ({ moduleType }) => moduleType === '_videoTap',
            ),
        ).toEqual([]);
    });

    it('can set every level by a signal', () => {
        const options = VIDEO_LEVELS.map(
            (name, i) => `${name}: $slider('${name}', 0, 0, ${i + 1})`,
        ).join(', ');
        const { levels, signals } = firstTrack(
            `pic: $v.osc(4).track({ ${options} })`,
        );
        expect(levels).toEqual({});
        expect(Object.keys(signals).toSorted()).toEqual(
            [...VIDEO_LEVELS].toSorted(),
        );
    });

    it('shares the slot of a signal that a picture reads too', () => {
        const { video } = firstTrack(`
const lfo = $sine('0.5hz').range(0, 1)
a: $v.osc(lfo).track({ opacity: lfo })
b: $v.osc(4).track({ x: lfo, y: $saw('0.1hz') })`);
        expect(video.uniforms).toHaveLength(2);
        expect(video.tracks.map(({ signals }) => signals)).toEqual([
            { opacity: { kind: 'uniform', slot: 0 } },
            {
                x: { kind: 'uniform', slot: 0 },
                y: { kind: 'uniform', slot: 1 },
            },
        ]);
    });

    it('keeps its signal when what comes before it is not drawn', () => {
        const { signals, video } = firstTrack(`
const unused = $v.osc($sine('1hz'))
pic: $v.osc(4).track({ hue: $saw('0.1hz') })`);
        expect(video.uniforms).toEqual([
            { kind: 'tap', slot: 0, tap: 0, value: 0 },
        ]);
        expect(signals).toEqual({ hue: { kind: 'uniform', slot: 0 } });
    });

    it('leaves the shaders of the patch as they are', () => {
        const wgsl = (track: string) =>
            exec(
                `a: $v.osc(4, $sine('1hz'))${track}\nb: a.blur()`,
            ).video!.tracks.map(({ pass }) => pass.wgsl);
        expect(
            wgsl(
                `.track({ opacity: $saw('1hz'), blend: 'add', zoom: 0.5, hue: 0.1 })`,
            ),
        ).toEqual(wgsl(''));
    });

    it('can have a const as its options', () => {
        for (const source of [
            `const options = { zoom: 0.5 }\npic: $v.osc(4).track(options)`,
            `const base = { zoom: 2 }\npic: $v.osc(4).track({ ...base, zoom: 0.5 })`,
        ]) {
            expect(firstTrack(source).levels.zoom, source).toBe(0.5);
        }
    });

    it('can have an object of any class as its options', () => {
        for (const options of [
            `Object.create({ zoom: 0.5 })`,
            `new (class { zoom = 0.5 })()`,
        ]) {
            expect(
                firstTrack(`pic: $v.osc(4).track(${options})`).levels.zoom,
                options,
            ).toBe(0.5);
        }
    });

    it('holds what the options were when it was called', () => {
        expect(
            firstTrack(
                `const o = { zoom: 0.5 }\nconst v = $v.osc(4)['track'](o)\no.zoom = 9\npic: v as VideoTrack`,
            ).levels.zoom,
        ).toBe(0.5);
    });

    it('goes on the name of another track, which stays a track of its own', () => {
        const { tracks } = exec(
            `back: $v.osc(4)\nsmall: back.track({ zoom: 0.5 })`,
        ).video!;
        expect(tracks.map(({ key }) => key)).toEqual(['back', 'small']);
    });

    it('can fade with its own brightness', () => {
        expect(
            firstTrack(`pic: $v.osc(4).track({ opacity: pic.toCV() })`).signals,
        ).toEqual({ opacity: { kind: 'uniform', slot: 0 } });
    });
});

describe('the engine', () => {
    it.each(VIDEO_BLENDS)('takes the blend %s', (blend) => {
        const { patch } = exec(`pic: $v.osc(4).track({ blend: '${blend}' })`);
        expect(patch.mixer!.video!.strips[0].blend).toBe(blend);
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('refuses any other', () => {
        const { patch } = exec(`pic: $v.osc(4)`);
        Object.assign(patch.mixer!.video!.strips[0], { blend: 'dissolve' });
        expect(() => validatePatchGraph(patch)).toThrow(/dissolve/);
    });
});

describe('an option a track cannot have', () => {
    const PICTURE = 'opacity, blend, x, y, zoom, hue and saturation';
    const SOUND = 'gain, pan, spread and sends';

    it.each(['gain', 'pan', 'spread', 'sends'])(
        'is %s on a picture',
        (option) => {
            expect(errorOf(`pic: $v.osc(4).track({ ${option}: 1 })`)).toBe(
                `\`${option}\` is for the .track of a sound, and this is a picture. The .track of a picture takes ${PICTURE} (line 1)`,
            );
        },
    );

    it.each(
        [...VIDEO_LEVELS, 'blend'].flatMap((option) =>
            [`$saw('c2')`, '$bus()', '$group()'].map((value) => [
                option,
                value,
            ]),
        ),
    )('is %s on %s', (option, value) => {
        expect(errorOf(`t: ${value}.track({ ${option}: 1 })`)).toBe(
            `\`${option}\` is for the .track of a picture, and this is a sound. The .track of a sound takes ${SOUND} (line 1)`,
        );
    });

    it.each([
        ['$v.osc(4)', PICTURE, 'name, mute and solo'],
        [`$saw('c2')`, SOUND, 'name, mute, solo and channels'],
    ])('is one that no track has: %s', (value, takes, label) => {
        for (const option of ['mute', 'solo', 'opactiy']) {
            expect(errorOf(`t: ${value}.track({ ${option}: 1 })`)).toBe(
                `.track has no \`${option}\` option: it takes ${takes}, and the track's label sets its ${label} (line 1)`,
            );
        }
    });
});

describe('a value that an option of a picture cannot have', () => {
    it.each([
        ['$v.shape(3)', 'opacity'],
        ['back', 'zoom'],
        [`$v.osc(4)['track']()`, 'hue'],
    ])('is a picture: %s', (value, option) => {
        expect(
            errorOf(
                `back: $v.osc(4)\npic: $v.osc(4).track({ ${option}: ${value} })`,
            ),
        ).toBe(
            `\`${option}\` is one value for the whole picture, so it takes a number or an audio signal. To shape a picture with another, chain .mask(...), as in $v.osc(10).mask($v.shape()) (line 2)`,
        );
    });

    it.each([
        ['x: NaN', '`x` must be a finite number or an audio signal, got NaN'],
        [
            'x: 1 / 0',
            '`x` must be a finite number or an audio signal, got Infinity',
        ],
        [
            `x: 'left'`,
            '`x` must be a finite number or an audio signal, got left',
        ],
        [
            'x: [0, 1]',
            '`x` must be a finite number or an audio signal, got 0,1',
        ],
        ['x: null', '`x` must be a finite number or an audio signal, got null'],
        [
            `blend: 'dissolve'`,
            `\`blend\` must be one of ${VIDEO_BLENDS.join(', ')}, got dissolve`,
        ],
        [
            'blend: 3',
            `\`blend\` must be one of ${VIDEO_BLENDS.join(', ')}, got 3`,
        ],
    ])('is %s', (option, message) => {
        expect(errorOf(`pic: $v.osc(4).track({ ${option} })`)).toBe(
            `.track: ${message} (line 1)`,
        );
    });

    it.each(['3', 'null', '[]', `$saw('c2')`, '$v.osc(4)'])(
        'is %s in place of the options',
        (value) => {
            expect(errorOf(`pic: $v.osc(4).track(${value})`)).toMatch(
                /^\.track takes an options object, got .* \(line 1\)$/,
            );
        },
    );
});

describe('a picture with its options', () => {
    it.each([
        `bass: $saw('c2').amp(v)`,
        `bass: $mix([$saw('c2'), v])`,
        `bass: [$saw('c2'), v]`,
        `bass: $saw(v)`,
    ])('is no signal for sound: %s', (line) => {
        expect(errorOf(`const v = $v.osc(4)['track']()\n${line}`)).toMatch(
            /^A picture is not a signal for sound\. .* \(line 2\)$/,
        );
    });

    it.each([`pic: $v.osc(4).add(v)`, `pic: $v.hue(v, 0.1)`])(
        'is no picture to build on: %s',
        (line) => {
            expect(errorOf(`const v = $v.osc(4)['track']()\n${line}`)).toMatch(
                /, got what \.track\(\) gives, which is only for a track's whole value \(line 2\)$/,
            );
        },
    );

    it('is a track that a label must show to be a picture', () => {
        expect(errorOf(`let v = $v.osc(4)['track']()\npic: v`)).toMatch(
            /^This track's value can be a picture, but the patch can't tell/,
        );
    });
});
