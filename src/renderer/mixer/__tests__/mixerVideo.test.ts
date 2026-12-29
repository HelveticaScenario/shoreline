import { beforeEach, describe, expect, test } from 'vitest';

import {
    DEFAULT_LEVELS,
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import {
    VIDEO_MAIN_KEY,
    type VideoStripDef,
} from '../../../shared/video/videoMix';
import { checkLiteralDrag } from '../../app/__tests__/dragChecks';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { createModelAnchors } from '../../app/modelAnchors';
import { mixerOn, SOURCE_ID, track } from './mixerHarness';

const SOURCE = 'back: $v.osc(9)\n';
const LABELLED = { sourceLocation: { column: 1, line: 1, offset: 0 } };
const back = (over: Partial<VideoStripDef> = {}) =>
    videoTrack('back', { ...LABELLED, ...over });
const levels = (over: Partial<typeof DEFAULT_LEVELS>) => ({
    levels: { ...DEFAULT_LEVELS, ...over },
});
/** A mixer showing the track `back` and Main, with `source` in the editor. */
const open = (source = SOURCE, strip = back(), main = videoMain(1)) =>
    mixerOn(source, [], [strip, main]);

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

describe('a level of a video track', () => {
    test('moves the picture and writes the option once per frame while dragged', () => {
        const { mixer, text, videoCalls } = open();
        mixer.video.change('back', 'opacity', 0.75, false);
        mixer.video.change('back', 'opacity', 0.5, false);
        expect(videoCalls).toEqual([
            ['back', { levels: { opacity: 0.75 } }, undefined],
            ['back', { levels: { opacity: 0.5 } }, undefined],
        ]);
        expect(mixer.store.videoStrip('back')?.levels.opacity).toBe(0.5);
        expect(text()).toBe(SOURCE);
        frames.next();
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.5 })\n');
    });

    test.each([
        ['opacity', 0.5, 1],
        ['x', 0.25, 0],
        ['y', -0.25, 0],
        ['zoom', 2, 1],
        ['hue', 0.1, 0],
        ['saturation', 0.5, 1],
    ] as const)(
        '%s loses its option when released at its default, not while dragging',
        (level, value, normal) => {
            const { mixer, text } = open();
            mixer.video.commit('back', level, value, false);
            expect(text()).toContain(`${level}: ${value}`);
            mixer.video.change('back', level, normal, false);
            frames.next();
            expect(text()).toContain(`${level}: ${normal}`);
            mixer.video.commit('back', level, normal, false);
            expect(text()).toBe(SOURCE);
        },
    );

    test('leaves the other options when it is reset', () => {
        const { mixer, text, videoCalls } = open(
            'back: $v.osc(9).track({ opacity: 0.5, x: 0.25 })\n',
            back(levels({ opacity: 0.5, x: 0.25 })),
        );
        mixer.video.reset('back', 'opacity');
        expect(videoCalls).toEqual([
            ['back', { levels: { opacity: 1 } }, undefined],
        ]);
        expect(text()).toBe('back: $v.osc(9).track({ x: 0.25 })\n');
    });

    test('moves only its value in the code', () => {
        const source =
            'back: $v.osc(9)\n    .track({ blend: "add", opacity: 1 })\n';
        const harness = open(source, back({ blend: 'add' }));
        const valueAt = (i: number) => 0.9 - i / 10;
        checkLiteralDrag(
            harness,
            (i) => {
                harness.mixer.video.change(
                    'back',
                    'opacity',
                    valueAt(i),
                    false,
                );
                frames.next();
            },
            (i) =>
                source.replace(
                    'opacity: 1',
                    `opacity: ${Number(valueAt(i).toFixed(2))}`,
                ),
            () => harness.mixer.video.commit('back', 'opacity', 0.5, false),
        );
    });

    test('takes no gesture while a signal or a slider sets it', () => {
        const { opacity: _, ...rest } = DEFAULT_LEVELS;
        const { mixer, text, videoCalls } = open(
            SOURCE,
            back({ levels: rest }),
        );
        for (const codeOnly of [false, true]) {
            mixer.video.change('back', 'opacity', 0.5, codeOnly);
            mixer.video.commit('back', 'opacity', 0.5, codeOnly);
        }
        mixer.video.reset('back', 'opacity');
        mixer.video.revert('back', 'opacity');
        mixer.applyRemote('back', {
            level: 'opacity',
            type: 'video',
            value: 0.5,
        });
        frames.next();
        expect(videoCalls).toEqual([]);
        expect(mixer.store.ghost('back')).toBeUndefined();
        expect(mixer.store.videoStrip('back')?.levels.opacity).toBeUndefined();
        expect(text()).toBe(SOURCE);
    });

    test("of a group is written after the group's function", () => {
        const source = 'shapes: $v.group((mix) => mix.bloom())\n';
        const { mixer, text } = open(
            source,
            videoTrack('shapes', { ...LABELLED, isGroup: true }),
        );
        mixer.video.commit('shapes', 'opacity', 0.5, false);
        expect(text()).toBe(
            'shapes: $v.group((mix) => mix.bloom()).track({ opacity: 0.5 })\n',
        );
        mixer.video.reset('shapes', 'opacity');
        expect(text()).toBe(source);
    });

    test('is not one of a sound track', () => {
        const { mixer, text, videoCalls } = mixerOn("lead: $sine('c4')\n", [
            track('lead'),
        ]);
        mixer.video.commit('lead', 'opacity', 0.5, false);
        mixer.video.setBlend('lead', 'add', false);
        mixer.applyRemote('lead', { type: 'blend', value: 'add' });
        expect(videoCalls).toEqual([]);
        expect(text()).toBe("lead: $sine('c4')\n");
    });
});

/** An update on its way may hold another value than the one that plays. */
describe('a move to the value that plays', () => {
    test('reaches the engine', () => {
        const { mixer, videoCalls } = open();
        mixer.video.reset('back', 'opacity');
        mixer.video.setBlend('back', 'normal', false);
        mixer.video.reset(VIDEO_MAIN_KEY, 'opacity');
        expect(videoCalls.map(([key, edit]) => [key, edit])).toEqual([
            ['back', { levels: { opacity: 1 } }],
            ['back', { blend: 'normal' }],
            [null, { levels: { opacity: 1 } }],
        ]);
    });

    test('reaches the engine from a peer', () => {
        const { mixer, videoCalls } = open();
        const reset = { level: 'opacity', type: 'video', value: null } as const;
        mixer.applyRemote('back', reset);
        mixer.applyRemote('back', { type: 'blend', value: null });
        expect(videoCalls.map(([key, edit]) => [key, edit])).toEqual([
            ['back', { levels: { opacity: 1 } }],
            ['back', { blend: 'normal' }],
        ]);
    });
});

test('an option taken out while an update waits is written again after it lands', () => {
    const { mixer, model, path, text } = open(
        'back: $v.osc(9).track({ opacity: 0.5 })\n',
        back(levels({ opacity: 0.5 })),
    );
    mixer.video.reset('back', 'opacity');
    expect(text()).toBe(SOURCE);
    mixer.commit({
        anchors: createModelAnchors(model, [{ column: 1, line: 1 }, null]),
        bufferPath: path,
        outputs: [],
        sourceId: SOURCE_ID,
        videoStrips: [back(levels({ opacity: 0.5 })), videoMain(1)],
    });
    mixer.video.commit('back', 'opacity', 0.25, false);
    expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.25 })\n');
});

describe('the Main of the pictures', () => {
    test('fades the screen and writes $v.setMainOpacity', () => {
        const { mixer, text, videoCalls } = open();
        mixer.video.change(VIDEO_MAIN_KEY, 'opacity', 0.5, false);
        frames.next();
        expect(videoCalls).toEqual([
            [null, { levels: { opacity: 0.5 } }, undefined],
        ]);
        expect(mixer.store.videoStrip(VIDEO_MAIN_KEY)?.levels.opacity).toBe(
            0.5,
        );
        expect(text()).toBe(`${SOURCE}$v.setMainOpacity(0.5)\n`);
        mixer.video.reset(VIDEO_MAIN_KEY, 'opacity');
        expect(text()).toBe(`${SOURCE}$v.setMainOpacity(1)\n`);
    });

    test('takes a code-only gesture without a label', () => {
        const { mixer, text, videoCalls } = open();
        mixer.video.commit(VIDEO_MAIN_KEY, 'opacity', 0.25, true);
        expect(videoCalls).toEqual([]);
        expect(mixer.store.ghost(VIDEO_MAIN_KEY)).toEqual({ opacity: 0.25 });
        mixer.video.revert(VIDEO_MAIN_KEY, 'opacity');
        expect(mixer.store.ghost(VIDEO_MAIN_KEY)).toBeUndefined();
        expect(text()).toBe(`${SOURCE}$v.setMainOpacity(1)\n`);
    });

    test('has no blend, mute or solo', () => {
        const { mixer, muteSoloCalls, text, videoCalls } = open();
        mixer.video.setBlend(VIDEO_MAIN_KEY, 'add', false);
        mixer.applyRemote(VIDEO_MAIN_KEY, { type: 'blend', value: 'add' });
        mixer.tracks.toggle(VIDEO_MAIN_KEY, 'mute', false);
        mixer.tracks.toggle(VIDEO_MAIN_KEY, 'solo', false);
        expect([videoCalls, muteSoloCalls]).toEqual([[], []]);
        expect(text()).toBe(SOURCE);
    });
});

describe('a code-only gesture', () => {
    test('writes the source and ghosts, leaving the picture', () => {
        const { mixer, text, videoCalls } = open();
        mixer.video.commit('back', 'opacity', 0.5, true);
        mixer.video.setBlend('back', 'screen', true);
        expect(videoCalls).toEqual([]);
        expect(mixer.store.videoStrip('back')).toEqual(back());
        expect(mixer.store.ghost('back')).toEqual({
            blend: 'screen',
            opacity: 0.5,
        });
        expect(text()).toBe(
            "back: $v.osc(9).track({ opacity: 0.5, blend: 'screen' })\n",
        );
    });

    test('is undone in the code by a revert, each control on its own', () => {
        const { mixer, text } = open();
        mixer.video.commit('back', 'opacity', 0.5, true);
        mixer.video.setBlend('back', 'screen', true);
        mixer.video.revert('back', 'opacity');
        expect(mixer.store.ghost('back')).toEqual({ blend: 'screen' });
        mixer.video.revertBlend('back');
        expect(mixer.store.ghost('back')).toBeUndefined();
        expect(text()).toBe(SOURCE);
    });

    test('leaves no ghost where the code has no place for it', () => {
        const unlabelled = open(SOURCE, back({ sourceLocation: undefined }));
        const named = open(
            [
                'const o = 0.5',
                "const mode = 'add'",
                'back: $v.osc(9).track({ opacity: o, blend: mode })',
                '$v.setMainOpacity(o)',
            ].join('\n'),
        );
        for (const { mixer, text } of [unlabelled, named]) {
            const before = text();
            mixer.video.change('back', 'opacity', 0.5, true);
            mixer.video.commit('back', 'opacity', 0.5, true);
            mixer.video.setBlend('back', 'screen', true);
            expect(mixer.store.ghost('back')).toBeUndefined();
            expect(text()).toBe(before);
        }
        named.mixer.video.commit(VIDEO_MAIN_KEY, 'opacity', 0.25, true);
        expect(named.mixer.store.ghost(VIDEO_MAIN_KEY)).toBeUndefined();
    });

    test('ghosts the value that the code leaves out', () => {
        const { mixer, text } = open(
            "back: $v.osc(9).track({ opacity: 0.5, blend: 'add' })\n",
            back({ blend: 'add', ...levels({ opacity: 0.5 }) }),
        );
        for (let i = 0; i < 2; i++) {
            mixer.video.change('back', 'opacity', 1, true);
            mixer.video.commit('back', 'opacity', 1, true);
            mixer.video.setBlend('back', 'normal', true);
            expect(mixer.store.ghost('back')).toEqual({
                blend: 'normal',
                opacity: 1,
            });
            expect(text()).toBe(SOURCE);
        }
    });

    test('ghosts against the end of the range that a value past it plays at', () => {
        const { mixer, text } = open(
            'back: $v.osc(9).track({ opacity: 3 })\n',
            back(levels({ opacity: 3 })),
        );
        mixer.video.commit('back', 'opacity', 0.5, true);
        mixer.video.revert('back', 'opacity');
        expect(mixer.store.ghost('back')).toBeUndefined();
        expect(text()).toBe('back: $v.osc(9)\n');
    });

    test('of a hue past half a turn is reverted to where it wraps round to', () => {
        const { mixer, text, videoCalls } = open(
            'back: $v.osc(9).track({ hue: 0.7 })\n',
            back(levels({ hue: 0.7 })),
        );
        mixer.video.commit('back', 'hue', 0.2, true);
        expect(mixer.store.ghost('back')).toEqual({ hue: 0.2 });
        mixer.video.revert('back', 'hue');
        expect(mixer.store.ghost('back')).toBeUndefined();
        expect(text()).toBe('back: $v.osc(9).track({ hue: -0.3 })\n');
        expect(videoCalls).toEqual([]);
    });

    test('gives way to a plain one', () => {
        const { mixer, videoCalls } = open();
        mixer.video.commit('back', 'opacity', 0.5, true);
        mixer.video.commit('back', 'opacity', 0.25, false);
        expect(videoCalls).toHaveLength(1);
        expect(mixer.store.ghost('back')).toBeUndefined();
    });

    test('a revert without a ghost writes nothing', () => {
        const source = 'back: $v.osc(9).track({ opacity: 0.5 })\n';
        const { mixer, text } = open(source);
        mixer.video.revert('back', 'opacity');
        mixer.video.revertBlend('back');
        expect(text()).toBe(source);
    });
});

test('a blend plays at once, is written, and loses its option at normal', () => {
    const { mixer, text, videoCalls } = open();
    mixer.video.setBlend('back', 'multiply', false);
    expect(mixer.store.videoStrip('back')?.blend).toBe('multiply');
    expect(text()).toBe("back: $v.osc(9).track({ blend: 'multiply' })\n");
    mixer.video.setBlend('back', 'normal', false);
    expect(videoCalls).toEqual([
        ['back', { blend: 'multiply' }, undefined],
        ['back', { blend: 'normal' }, undefined],
    ]);
    expect(text()).toBe(SOURCE);
});

test("a peer's moves glide, show, and leave the code to the session", () => {
    const { mixer, text, videoCalls } = open();
    const move = (value: number | null) =>
        ({ level: 'opacity', type: 'video', value }) as const;
    mixer.applyRemote('back', move(0.5), true);
    mixer.applyRemote('back', move(null));
    mixer.applyRemote(VIDEO_MAIN_KEY, move(0.25), true);
    mixer.applyRemote('back', { type: 'blend', value: 'add' });
    mixer.applyRemote('back', { type: 'blend', value: null });
    expect(videoCalls).toEqual([
        ['back', { levels: { opacity: 0.5 } }, 0.08],
        ['back', { levels: { opacity: 1 } }, 0.03],
        [null, { levels: { opacity: 0.25 } }, 0.08],
        ['back', { blend: 'add' }, undefined],
        ['back', { blend: 'normal' }, undefined],
    ]);
    expect(mixer.store.videoStrip('back')).toEqual(back());
    expect(mixer.store.videoStrip(VIDEO_MAIN_KEY)?.levels.opacity).toBe(0.25);
    expect(text()).toBe(SOURCE);
});
