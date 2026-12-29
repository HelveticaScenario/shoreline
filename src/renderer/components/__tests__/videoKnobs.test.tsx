// @vitest-environment jsdom

/** The five knobs of a video strip, which all work alike. */
import { act } from 'react';
import { beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_LEVELS } from '../../../shared/video/__tests__/stripState';
import {
    VIDEO_LEVEL_RANGES,
    type VideoLevel,
} from '../../../shared/video/videoMix';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { knobPointerTransform } from '../../mixer/knobPaint';
import { mixerFrames } from '../../video/mixerFrames';
import { holdByPeer, key, open, pointer, SOURCE } from './videoStripHarness';

interface KnobCase {
    level: Exclude<VideoLevel, 'opacity'>;
    name: string;
    /** What a drag up by a tenth of the sweep adds to the default. */
    up: number;
    /** Whether the default is the middle of the range. */
    marked: boolean;
}

const KNOBS: KnobCase[] = [
    { level: 'x', marked: true, name: 'X', up: 0.2 },
    { level: 'y', marked: true, name: 'Y', up: 0.2 },
    { level: 'zoom', marked: false, name: 'Zoom', up: 1.4 },
    { level: 'hue', marked: true, name: 'Hue', up: 0.1 },
    { level: 'saturation', marked: true, name: 'Saturation', up: 1.2 },
];

beforeEach(() => {
    stubFrames();
    Element.prototype.setPointerCapture = () => {};
});

const written = (level: VideoLevel, value: number) =>
    `back: $v.osc(9).track({ ${level}: ${value} })\n`;

describe.each(KNOBS)('the $level knob', ({ level, name, up, marked }) => {
    const { min, max, default: initial } = VIDEO_LEVEL_RANGES[level];

    /** The strip with the knob at `value`, or set by a signal without one. */
    const openAt = (value?: number, source = SOURCE) => {
        const harness = open(source, {
            levels: { ...DEFAULT_LEVELS, [level]: value },
        });
        return {
            ...harness,
            knob: harness.slider('back', name),
            /** Where a pointer of the knob stands, null without one. */
            at: (part: 'pointer' | 'ghost') =>
                harness
                    .slider('back', name)
                    .querySelector(`.vu-knob-${part}`)
                    ?.getAttribute('transform') ?? null,
        };
    };
    const standsAt = (value: number) =>
        knobPointerTransform(value, { max, min, origin: initial });

    test('changes the picture live and writes one undo step', () => {
        const { at, knob, model, text, videoCalls } = openAt(initial);
        pointer(knob, 'pointerdown', 50);
        expect(videoCalls).toEqual([]);
        pointer(knob, 'pointermove', 40);
        expect(videoCalls).toEqual([
            ['back', { levels: { [level]: up } }, undefined],
        ]);
        expect(at('pointer')).toBe(standsAt(up));
        pointer(knob, 'pointerup', 40);
        expect(text()).toBe(written(level, up));
        void model.undo();
        expect(text()).toBe(SOURCE);
    });

    test('loses its option when let go at the default', () => {
        const { knob, text } = openAt(up, written(level, up));
        pointer(knob, 'pointerdown', 40);
        pointer(knob, 'pointermove', 50);
        pointer(knob, 'pointerup', 50);
        expect(text()).toBe(SOURCE);
    });

    test('resets on a right-click', () => {
        const { knob, text, videoCalls } = openAt(up, written(level, up));
        pointer(knob, 'contextmenu', 0, { button: 2 });
        expect(videoCalls).toEqual([
            ['back', { levels: { [level]: initial } }, undefined],
        ]);
        expect(text()).toBe(SOURCE);
    });

    test('with Ctrl or Cmd changes the code alone, until it is reverted', () => {
        const { at, knob, text, videoCalls } = openAt(initial);
        expect(at('ghost')).toBeNull();
        pointer(knob, 'pointerdown', 50, { metaKey: true });
        pointer(knob, 'pointermove', 40);
        pointer(knob, 'pointerup', 40);
        expect(text()).toBe(written(level, up));
        expect(at('ghost')).toBe(standsAt(up));
        expect(at('pointer')).toBe(standsAt(initial));
        pointer(knob, 'contextmenu', 0, { button: 2, ctrlKey: true });
        expect(videoCalls).toEqual([]);
        expect(text()).toBe(SOURCE);
        expect(at('ghost')).toBeNull();
    });

    test('stands where a value past its end plays, and drags from there', () => {
        const past = max + 7.2;
        const { at, knob, text } = openAt(past, written(level, past));
        const playing = level === 'hue' ? -0.3 : max;
        expect(at('pointer')).toBe(standsAt(playing));
        expect(Number(knob.getAttribute('aria-valuenow'))).toBe(playing);
        expect(knob.title).toMatch(new RegExp(`^${name} ${past} \\(drag`));
        pointer(knob, 'pointerdown', 50);
        pointer(knob, 'pointermove', 60);
        pointer(knob, 'pointerup', 60);
        expect(text()).toBe(written(level, playing - (max - min) / 10));
    });

    test('that a signal or a slider sets follows the picture and takes no input', () => {
        const { at, knob, slider, mixer, text, videoCalls } = openAt();
        act(() =>
            mixerFrames.publish({
                values: new Map([['back', { [level]: up }]]),
            }),
        );
        expect(at('pointer')).toBe(standsAt(up));
        pointer(knob, 'pointerdown', 50);
        pointer(knob, 'pointermove', 20);
        pointer(knob, 'pointerup', 20);
        pointer(knob, 'contextmenu', 20, { button: 2 });
        key(knob, 'keydown', 'Home');
        expect(videoCalls).toEqual([]);
        expect(text()).toBe(SOURCE);
        expect(knob.title).toBe(`${name} (set by a signal or slider)`);

        // An update that sets a number hands the knob back.
        act(() =>
            mixer.store.updateVideoStrip('back', (strip) => ({
                ...strip,
                levels: DEFAULT_LEVELS,
            })),
        );
        expect(at('pointer')).toBe(standsAt(initial));
        expect(slider('back', name).tabIndex).toBe(0);
        expect(mixerFrames.wanted).toBe(false);
    });

    test('is held while a peer moves it', () => {
        const { knob, mixer, slider, videoCalls } = openAt(initial);
        holdByPeer(mixer, level);
        expect(knob.title).toBe(`${name} — being controlled by Ada`);
        pointer(knob, 'pointerdown', 50);
        pointer(knob, 'pointermove', 40);
        pointer(knob, 'pointerup', 40);
        expect(videoCalls).toEqual([]);
        expect(slider('back').getAttribute('aria-disabled')).toBe('false');
    });

    test('moves by the keys', () => {
        const { knob, text } = openAt(initial);
        key(knob, 'keydown', 'PageUp');
        key(knob, 'keyup', 'PageUp');
        expect(text()).toBe(written(level, up));
        key(knob, 'keydown', 'ArrowUp');
        key(knob, 'keyup', 'ArrowUp');
        expect(Number(knob.getAttribute('aria-valuenow'))).toBeCloseTo(
            up + 0.01,
        );
        key(knob, 'keydown', 'Home');
        key(knob, 'keyup', 'Home');
        expect(text()).toBe(written(level, min));
    });

    test('has a mark where its default is the middle', () => {
        const { knob } = openAt(initial);
        expect(knob.querySelector('.vu-knob-detent') !== null).toBe(marked);
    });
});

test('Main has a fader alone', () => {
    const { container } = open();
    const main = container.querySelector('.vu-meter--main')!;
    expect(main.querySelectorAll('[role="slider"]')).toHaveLength(1);
    expect(main.querySelector('.strip-picture')).toBeNull();
});
