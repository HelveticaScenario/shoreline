import type { VideoLevels } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { LevelGlides } from './levelGlides';
import {
    mainOpacity,
    playedLevels,
    tracksToDraw,
    trackLooks,
} from './stripStates';
import {
    DEFAULT_LEVELS,
    stripState,
} from '../../shared/video/__tests__/stripState';

/** A pass that reads the tracks `reads` by name and the mixes of the groups
 *  `groupMixes`, and stores the delays `delays`. */
const pass = (
    reads: string[] = [],
    delays: string[] = [],
    groupMixes: number[] = [],
) => ({ delays, groupMixes, reads });
type Pass = ReturnType<typeof pass> | null;

/** The mix that hides the tracks `muted`, or all but `soloed` when given. */
const mixOf = (keys: string[], muted: string[] = [], soloed?: string) => ({
    strips: keys.map((key) =>
        stripState(key, {
            readable: !muted.includes(key),
            shown: soloed === undefined ? !muted.includes(key) : key === soloed,
        }),
    ),
    updateId: 1,
});

/** How each of `tracks` mixes on the first frame that plays `mix`. */
const looksOf = (
    tracks: Parameters<typeof trackLooks>[0],
    mix: Parameters<typeof trackLooks>[1],
    slots: number[] = [],
) => trackLooks(tracks, mix, Float32Array.from(slots), new LevelGlides());

/** What a frame does, as `key`, then `drawn`, then what its name gives. */
function frame(
    passes: Record<string, Pass>,
    {
        drawOrder = Object.keys(passes),
        groups = {},
        muted,
        namesKept,
        ownKept,
        pictures = {},
        picturesUsed = [0],
        readers = [],
        soloed,
        wanted,
    }: {
        drawOrder?: string[];
        /** The group that each track plays into, none when left out. */
        groups?: Record<string, number>;
        muted?: string[];
        namesKept?: string[];
        ownKept?: string[];
        /** The number of the picture that each track plays into, 0 when left out. */
        pictures?: Record<string, number>;
        picturesUsed?: number[];
        readers?: Pass[];
        soloed?: string;
        wanted?: string[];
    } = {},
): string[] {
    const keys = Object.keys(passes);
    const program = {
        drawOrder: drawOrder.map((key) => keys.indexOf(key)),
        namesKept: new Set(namesKept),
        ownKept: new Set(ownKept),
        picturesUsed: new Set(picturesUsed),
        tracks: keys.map((key) => ({
            group: groups[key],
            key,
            pass: passes[key],
            picture: pictures[key] ?? 0,
            signals: {},
        })),
    };
    const looks = looksOf(program.tracks, mixOf(keys, muted, soloed));
    return tracksToDraw(program, looks, readers, new Set(wanted)).map(
        ({ index, isDrawn, name }) =>
            [keys[index], isDrawn && 'drawn', name].filter(Boolean).join(' '),
    );
}

describe('the tracks a frame draws', () => {
    it('are those that show and those that store a frame delay', () => {
        expect(
            frame(
                { back: pass(), late: pass([], ['late/1/1']), front: pass() },
                { muted: ['back', 'late'] },
            ),
        ).toEqual(['late drawn', 'front drawn']);
    });

    it('are those that a drawn track reads by name, through any number', () => {
        const passes = { a: pass(), b: pass(['a']), c: pass(['b']), d: pass() };
        expect(frame(passes, { soloed: 'c' })).toEqual([
            'a drawn picture',
            'b drawn picture',
            'c drawn',
        ]);
        expect(frame(passes, { soloed: 'd' })).toEqual(['d drawn']);
    });

    it('are not those behind a muted one', () => {
        expect(
            frame(
                { a: pass(), b: pass(['a']), c: pass(['b']) },
                { muted: ['a', 'b'] },
            ),
        ).toEqual(['b nothing', 'c drawn']);
        expect(
            frame({ a: pass(), b: pass(['a']) }, { muted: ['a', 'b'] }),
        ).toEqual([]);
    });

    it('are those whose own picture the next frame reads, hidden or not', () => {
        expect(
            frame(
                { back: pass(), trail: pass(['back']) },
                { muted: ['trail'], ownKept: ['trail'], soloed: 'none' },
            ),
        ).toEqual(['back drawn picture', 'trail drawn']);
    });

    it('are those whose name the next frame reads, unless it gives nothing', () => {
        const passes = { a: pass(), b: pass(['a']) };
        const names = { namesKept: ['b'], soloed: 'none' };
        expect(frame(passes, names)).toEqual([
            'a drawn picture',
            'b drawn picture',
        ]);
        expect(frame(passes, { ...names, muted: ['b'] })).toEqual([
            'b nothing',
        ]);
    });

    it('are those that a preview or the delays pass reads by name', () => {
        const passes = { a: pass(), b: pass(['a']) };
        expect(
            frame(passes, { readers: [null, pass(['b'])], soloed: 'a' }),
        ).toEqual(['a drawn picture', 'b drawn picture']);
        expect(
            frame(passes, { muted: ['a', 'b'], readers: [pass(['b'])] }),
        ).toEqual(['b nothing']);
    });

    it('come in the draw order, whatever line they are on', () => {
        expect(
            frame(
                { front: pass(['back']), back: pass() },
                { drawOrder: ['back', 'front'] },
            ),
        ).toEqual(['back drawn picture', 'front drawn']);
    });

    it('run a muted delay whose name reads nothing', () => {
        expect(
            frame(
                { late: pass([], ['late/1/1']), front: pass(['late']) },
                { muted: ['late'] },
            ),
        ).toEqual(['late drawn nothing', 'front drawn']);
    });

    it('leave out one WebGPU rejected, whose name reads nothing', () => {
        expect(frame({ a: null, b: pass(['a']) })).toEqual([
            'a nothing',
            'b drawn',
        ]);
    });

    it('are those of the pictures the frame has a use for', () => {
        const passes = { back: pass(), loop: pass(), far: pass() };
        const pictures = { far: 2, loop: 1 };
        expect(frame(passes, { pictures })).toEqual(['back drawn']);
        expect(frame(passes, { pictures, picturesUsed: [0, 1] })).toEqual([
            'back drawn',
            'loop drawn',
        ]);
        expect(frame(passes, { pictures, picturesUsed: [2] })).toEqual([
            'far drawn',
        ]);
        expect(
            frame(
                { late: pass([], ['late/1/1']), read: pass() },
                {
                    pictures: { late: 1, read: 1 },
                    readers: [pass(['read'])],
                },
            ),
        ).toEqual(['late drawn', 'read drawn picture']);
    });

    it('are those of a group whose mix something drawn reads', () => {
        const passes = {
            dot: pass(),
            inner: pass([], [], [1]),
            ring: pass(),
            outer: pass([], [], [0]),
            back: pass(),
        };
        const groups = { dot: 1, inner: 0, ring: 0 };
        expect(frame(passes, { groups })).toEqual([
            'dot drawn',
            'inner drawn',
            'ring drawn',
            'outer drawn',
            'back drawn',
        ]);
        expect(frame(passes, { groups, muted: ['inner'] })).toEqual([
            'ring drawn',
            'outer drawn',
            'back drawn',
        ]);
        expect(frame(passes, { groups, muted: ['outer'] })).toEqual([
            'back drawn',
        ]);
        expect(
            frame(passes, {
                groups,
                muted: ['outer'],
                readers: [pass([], [], [1])],
            }),
        ).toEqual(['dot drawn', 'back drawn']);
    });

    it('are those of a closed group that are read by name or store a delay', () => {
        const passes = {
            dot: pass(),
            late: pass([], ['late/1/1']),
            ring: pass(),
            shapes: pass([], [], [0]),
            echo: pass(['dot']),
        };
        expect(
            frame(passes, {
                groups: { dot: 0, late: 0, ring: 0 },
                muted: ['shapes'],
            }),
        ).toEqual(['dot drawn picture', 'late drawn', 'echo drawn']);
    });

    it('are none of a group that only its picture has a use for', () => {
        expect(
            frame({ dot: pass() }, { groups: { dot: 0 }, picturesUsed: [0] }),
        ).toEqual([]);
    });

    it('are those wanted by themselves, muted or not, with what they read', () => {
        const passes = {
            a: pass(),
            b: pass(['a']),
            dot: pass(),
            shapes: pass([], [], [0]),
            bad: null,
            back: pass(),
        };
        const options = {
            groups: { dot: 0 },
            muted: ['b', 'shapes'],
            picturesUsed: [1],
        };
        expect(frame(passes, { ...options, wanted: ['b'] })).toEqual([
            'a drawn picture',
            'b drawn',
        ]);
        expect(
            frame(passes, { ...options, wanted: ['shapes', 'bad', 'other'] }),
        ).toEqual(['dot drawn', 'shapes drawn']);
    });

    it('are none before the engine has told which show', () => {
        const program = {
            drawOrder: [0],
            namesKept: new Set<string>(),
            ownKept: new Set<string>(),
            picturesUsed: new Set([0]),
            tracks: [{ key: 'a', pass: pass(), picture: 0, signals: {} }],
        };
        const looks = looksOf(program.tracks, null);
        expect(looks).toEqual([expect.objectContaining({ name: 0, shown: 0 })]);
        expect(tracksToDraw(program, looks, [])).toEqual([]);
    });
});

describe('how a track mixes', () => {
    it('takes a level from its signal, and any other from the mix', () => {
        const { opacity: _, ...levels } = DEFAULT_LEVELS;
        const [look] = looksOf(
            [
                {
                    key: 'a',
                    pass: pass(),
                    picture: 3,
                    signals: { opacity: { kind: 'uniform', slot: 1 } },
                },
            ],
            {
                strips: [
                    stripState('a', {
                        blend: 'screen',
                        levels: { ...levels, zoom: 2 },
                        shown: false,
                    }),
                ],
                updateId: 1,
            },
            [0.5, 0.25],
        );
        expect(look).toEqual({
            blend: 'screen',
            hue: 0,
            name: 0.25,
            saturation: 1,
            shown: 0,
            stack: 3,
            x: 0,
            y: 0,
            zoom: 2,
        });
    });

    it('is laid into the mix of its group, hidden or not', () => {
        const member = {
            group: 2,
            key: 'a',
            pass: pass(),
            picture: 3,
            signals: {},
        };
        const stacks = (mix: Parameters<typeof trackLooks>[1]) =>
            looksOf([member, { ...member, group: undefined }], mix).map(
                ({ stack }) => stack,
            );
        expect(stacks(mixOf(['a']))).toEqual([18, 3]);
        expect(stacks(null)).toEqual([18, 3]);
    });

    it('wraps a hue, and stops the other levels at the ends of their range', () => {
        const look = (levels: VideoLevels) =>
            looksOf([{ key: 'a', pass: pass(), picture: 0, signals: {} }], {
                strips: [
                    stripState('a', {
                        levels: { ...DEFAULT_LEVELS, ...levels },
                    }),
                ],
                updateId: 1,
            })[0];
        expect(look({ hue: 0.7 }).hue).toBeCloseTo(-0.3);
        expect(look({ hue: -3.4 }).hue).toBeCloseTo(-0.4);
        expect([look({ hue: 0.5 }).hue, look({ hue: -0.5 }).hue]).toEqual([
            0.5, -0.5,
        ]);
        expect(
            look({ opacity: 3, saturation: 9, x: -4, y: 4, zoom: 40 }),
        ).toMatchObject({
            name: 1,
            saturation: 2,
            shown: 1,
            x: -1,
            y: 1,
            zoom: 4,
        });
        expect(look({ opacity: -1, zoom: -1 })).toMatchObject({
            shown: 0,
            zoom: 0,
        });
    });
});

it('tells what each level plays at, held in its range, of a rejected track too', () => {
    const { opacity: _, ...levels } = DEFAULT_LEVELS;
    const glides = new LevelGlides();
    const mix = {
        strips: [
            stripState('back', { levels: { ...levels, zoom: 40 } }),
            stripState('broken'),
        ],
        updateId: 1,
    };
    const signal = { kind: 'uniform', slot: 0 } as const;
    trackLooks(
        [
            {
                key: 'back',
                pass: pass(),
                picture: 0,
                signals: { opacity: signal },
            },
            { key: 'broken', pass: null, picture: 0, signals: {} },
        ],
        mix,
        Float32Array.of(0.25),
        glides,
    );
    expect(Object.fromEntries(playedLevels(glides))).toEqual({
        back: { ...levels, opacity: 0.25, zoom: 4 },
        broken: DEFAULT_LEVELS,
    });
});

describe('the main opacity', () => {
    const play = (
        signal: Parameters<typeof mainOpacity>[0],
        number?: number,
        slots: number[] = [],
    ) =>
        mainOpacity(
            signal,
            { mainOpacity: number, strips: [], updateId: 1 },
            Float32Array.from(slots),
            new LevelGlides(),
        );

    it('is what the mix or a signal sets, held from 0 to 1', () => {
        expect(play(undefined, 0.25)).toBe(0.25);
        expect(play(undefined, 3)).toBe(1);
        expect(play({ kind: 'uniform', slot: 1 }, undefined, [0, 0.5])).toBe(
            0.5,
        );
        expect(play({ kind: 'uniform', slot: 0 }, undefined, [-2])).toBe(0);
        expect(play({ kind: 'uniform', slot: 0 }, undefined, [NaN])).toBe(1);
    });

    it('is none before the engine has told which tracks show', () => {
        expect(
            mainOpacity(undefined, null, new Float32Array(), new LevelGlides()),
        ).toBe(0);
    });
});
