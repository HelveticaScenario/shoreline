// @vitest-environment jsdom

/** The fader and the blend menu of a video strip, and Main's fader. */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { VideoBlend } from '@modular/core';
import { PEER_PALETTE } from '../../../shared/palette';
import {
    DEFAULT_LEVELS,
    videoMain,
} from '../../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import { unmount } from '../../__tests__/mount';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { mixerFrames } from '../../video/mixerFrames';
import { holdByPeer, key, open, pointer, SOURCE } from './videoStripHarness';

const { opacity: _, ...WITHOUT_OPACITY } = DEFAULT_LEVELS;

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
    // A pointer at 25 px on the scale is at an opacity of 0.75.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 0, 100, 100),
    );
    Element.prototype.setPointerCapture = () => {};
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** Opens the menu and picks `label`. */
const pick = async (
    menu: HTMLElement,
    label: string,
    init: MouseEventInit = {},
) => {
    act(() => menu.click());
    const option = [
        ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((o) => o.textContent === label)!;
    await act(async () => {
        option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        option.dispatchEvent(
            new MouseEvent('click', { bubbles: true, detail: 1, ...init }),
        );
    });
};

describe('the opacity fader', () => {
    test('goes to the press, fades live, and writes once a drag', () => {
        const { marks, model, slider, text, videoCalls } = open();
        const fader = slider('back');
        pointer(fader, 'pointerdown', 25);
        pointer(fader, 'pointermove', 40);
        expect(videoCalls.map(([target, edit]) => [target, edit])).toEqual([
            ['back', { levels: { opacity: 0.75 } }],
            ['back', { levels: { opacity: 0.6 } }],
        ]);
        expect(marks('back')).toEqual(['0.6']);
        frames.next();
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.6 })\n');
        pointer(fader, 'pointermove', 150);
        pointer(fader, 'pointerup', 150);
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0 })\n');
        void model.undo();
        expect(text()).toBe(SOURCE);
    });

    test('resets on a right-click, and not on a double-click', () => {
        const { slider, text, videoCalls } = open(
            'back: $v.osc(9).track({ opacity: 0.5 })\n',
            { levels: { ...DEFAULT_LEVELS, opacity: 0.5 } },
        );
        pointer(slider('back'), 'dblclick', 25);
        expect(videoCalls).toEqual([]);
        pointer(slider('back'), 'contextmenu', 25, { button: 2 });
        expect(videoCalls).toEqual([
            ['back', { levels: { opacity: 1 } }, undefined],
        ]);
        expect(text()).toBe(SOURCE);
    });

    test('moves by the keys, a held one as one undo step', () => {
        const { model, slider, text } = open();
        const fader = slider('back');
        expect(fader.tabIndex).toBe(0);
        key(fader, 'keydown', 'PageDown');
        key(fader, 'keydown', 'PageDown');
        key(fader, 'keydown', 'ArrowDown');
        key(fader, 'keyup', 'ArrowDown');
        expect(fader.getAttribute('aria-valuenow')).toBe('0.79');
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.79 })\n');
        void model.undo();
        expect(text()).toBe(SOURCE);
    });

    test('with Ctrl or Cmd changes the code alone and leaves a ghost', () => {
        const { marks, slider, text, videoCalls } = open();
        const fader = slider('back');
        pointer(fader, 'pointerdown', 75, { metaKey: true });
        pointer(fader, 'pointerup', 75);
        expect(videoCalls).toEqual([]);
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.25 })\n');
        expect(marks('back')).toEqual(['0.25', '1']);
        pointer(fader, 'contextmenu', 75, { button: 2, ctrlKey: true });
        expect(text()).toBe(SOURCE);
        expect(marks('back')).toEqual(['1']);
    });

    test('of Main fades the screen and writes its call', () => {
        const { slider, text, videoCalls } = open();
        pointer(slider('Main'), 'pointerdown', 50);
        expect(videoCalls).toEqual([
            [null, { levels: { opacity: 0.5 } }, undefined],
        ]);
        pointer(slider('Main'), 'pointerup', 50);
        expect(text()).toBe(`${SOURCE}$v.setMainOpacity(0.5)\n`);
        pointer(slider('Main'), 'contextmenu', 50, { button: 2 });
        expect(text()).toBe(`${SOURCE}$v.setMainOpacity(1)\n`);
    });

    test('shows a value past its range at the end, and steps back from there', () => {
        const { marks, slider, text } = open(
            'back: $v.osc(9).track({ opacity: 3 })\n',
            { levels: { ...DEFAULT_LEVELS, opacity: 3 } },
        );
        const fader = slider('back');
        expect(marks('back')).toEqual(['1']);
        expect(fader.title).toMatch(/^Opacity 3 /);
        key(fader, 'keydown', 'ArrowDown');
        key(fader, 'keyup', 'ArrowDown');
        expect(text()).toBe('back: $v.osc(9).track({ opacity: 0.99 })\n');
    });

    test('that a signal or a slider sets follows the picture and takes no input', () => {
        const { marks, mixer, slider, text, videoCalls } = open(
            SOURCE,
            { levels: WITHOUT_OPACITY },
            videoMain(),
        );
        const frame = (back: number, main: number) =>
            act(() =>
                mixerFrames.publish({
                    values: new Map([
                        ['back', { opacity: back }],
                        [VIDEO_MAIN_KEY, { opacity: main }],
                    ]),
                }),
            );
        expect(marks('back')).toEqual(['']);
        frame(0.3, 0.8);
        expect([marks('back'), marks('Main')]).toEqual([['0.3'], ['0.8']]);
        const fader = slider('back');
        for (const type of ['pointerdown', 'pointerup']) {
            pointer(fader, type, 75);
        }
        pointer(fader, 'contextmenu', 75, { button: 2 });
        key(fader, 'keydown', 'Home');
        expect(videoCalls).toEqual([]);
        expect(text()).toBe(SOURCE);
        expect(fader.tabIndex).toBe(-1);
        expect(fader.title).toBe('Opacity (set by a signal or slider)');

        // An update that sets a number hands the fader back.
        act(() =>
            mixer.store.updateVideoStrip('back', (strip) => ({
                ...strip,
                levels: DEFAULT_LEVELS,
            })),
        );
        frame(0.3, 0.6);
        expect([marks('back'), marks('Main')]).toEqual([['1'], ['0.6']]);
        expect(slider('back').tabIndex).toBe(0);
    });

    test('asks for no frames while a number sets it, nor once the panel closes', () => {
        open();
        expect(mixerFrames.wanted).toBe(false);
        open(SOURCE, { levels: WITHOUT_OPACITY });
        expect(mixerFrames.wanted).toBe(true);
        unmount();
        expect(mixerFrames.wanted).toBe(false);
    });

    test('is held while a peer moves it, and only that one', () => {
        const { mixer, slider, videoCalls } = open();
        holdByPeer(mixer, 'opacity');
        const fader = slider('back');
        expect(fader.title).toBe('Opacity — being controlled by Ada');
        expect(fader.style.getPropertyValue('--lock-color')).toBe(
            PEER_PALETTE[0],
        );
        pointer(fader, 'pointerdown', 50);
        pointer(fader, 'contextmenu', 50, { button: 2 });
        expect(videoCalls).toEqual([]);
        expect(slider('Main').ariaDisabled).not.toBe('true');
        expect(slider('Main').title).toMatch(/^Opacity 1 /);
    });
});

describe('the blend menu', () => {
    const blended = (blend: VideoBlend) =>
        open(`back: $v.osc(9).track({ blend: '${blend}' })\n`, {
            blend,
        });

    test('lists the blends in words and writes their names', async () => {
        const { menu, text, videoCalls } = open();
        expect(menu().textContent).toBe('Normal');
        await pick(menu(), 'Soft light');
        expect(videoCalls).toEqual([
            ['back', { blend: 'softLight' }, undefined],
        ]);
        expect(menu().textContent).toBe('Soft light');
        expect(text()).toBe("back: $v.osc(9).track({ blend: 'softLight' })\n");
    });

    test('loses the option at Normal and on a right-click', async () => {
        const { menu, text } = blended('add');
        await pick(menu(), 'Normal');
        expect(text()).toBe(SOURCE);
        await pick(menu(), 'Screen');
        pointer(menu(), 'contextmenu', 0, { button: 2 });
        expect(text()).toBe(SOURCE);
        expect(menu().textContent).toBe('Normal');
    });

    test('with Ctrl or Cmd changes the code alone, and marks it', async () => {
        const { menu, text, videoCalls } = open();
        const marker = () => document.querySelector('.control-unsynced');
        expect(marker()).toBeNull();
        await pick(menu(), 'Color dodge', { metaKey: true });
        expect(videoCalls).toEqual([]);
        expect(menu().textContent).toBe('Normal');
        expect(menu().title).toMatch(/^The code has Color dodge/);
        expect(marker()).not.toBeNull();
        expect(text()).toBe("back: $v.osc(9).track({ blend: 'colorDodge' })\n");
        pointer(menu(), 'contextmenu', 0, { button: 2, ctrlKey: true });
        expect(text()).toBe(SOURCE);
        expect(marker()).toBeNull();
    });

    test('puts the code back when the blend that plays is picked', async () => {
        const { menu, text, videoCalls } = open();
        await pick(menu(), 'Add', { metaKey: true });
        await pick(menu(), 'Normal');
        expect(videoCalls).toEqual([['back', { blend: 'normal' }, undefined]]);
        expect(text()).toBe(SOURCE);
        expect(document.querySelector('.control-unsynced')).toBeNull();
    });
});
