// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import {
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import { mixerOn, track } from '../../mixer/__tests__/mixerHarness';
import { VideoMixerPanel } from '../VideoMixerPanel';
import './onScreen';

const SOURCE = [
    "lead: $sine('c4')",
    'back: $v.osc(10)',
    'trail$1: $v.src(1).add(back)',
    'show: $v.src(1)',
    '',
].join('\n');

const onHistory = vi.fn();
const onJump = vi.fn();

beforeEach(() => {
    onHistory.mockReset();
    onJump.mockReset();
});

function open(
    videoStrips = [
        videoTrack('back'),
        videoTrack('trail', { picture: 1 }),
        videoTrack('show'),
    ],
) {
    const harness = mixerOn(
        SOURCE,
        [track('lead')],
        videoStrips.length === 0 ? [] : [...videoStrips, videoMain(1)],
    );
    const container = mount(
        createElement(VideoMixerPanel, {
            mixer: harness.mixer,
            onHistory,
            onJump,
        }),
    );
    const strips = () => [
        ...container.querySelectorAll<HTMLElement>(
            '.video-strip:not(.vu-meter--main)',
        ),
    ];
    return {
        ...harness,
        button: (label: string) =>
            container.querySelector<HTMLElement>(
                `button[aria-label="${label}"]`,
            )!,
        container,
        /** The names of the strips that show as hidden. */
        dimmed: () =>
            strips()
                .filter((s) => s.classList.contains('vu-meter--suppressed'))
                .map((s) => s.dataset.videoKey),
        /** The strips of the tracks, without Main. */
        strips,
    };
}

/** What a strip's header reads. */
const nameOf = (strip: HTMLElement) =>
    strip.querySelector('.vu-meter-header')!.textContent;

/** Clicks `target` and lets the engine's answer arrive. */
const click = (target: HTMLElement, init: MouseEventInit = {}) =>
    act(async () => {
        target.dispatchEvent(
            new MouseEvent('click', { bubbles: true, ...init }),
        );
    });

test('has a strip for each picture in line order, with its number', () => {
    const { strips } = open();
    expect(strips().map(nameOf)).toEqual(['back', 'trail$1', 'show']);
});

test('shows and names a strip as its label reads, and edits it by its name', async () => {
    const { button, muteSoloCalls, strips } = open([
        videoTrack('big_shape', { label: 'big shape', picture: 2 }),
    ]);
    expect(nameOf(strips()[0])).toBe('big shape$2');
    expect(
        strips()[0].querySelector<HTMLElement>('.vu-meter-header')!.title,
    ).toContain('big_shape (picture 2)');
    await click(button('big shape: Mute'));
    await click(button('big shape: Solo'));
    expect(muteSoloCalls).toEqual([
        ['big_shape', true, undefined],
        ['big_shape', undefined, true],
    ]);
});

test('ends in Main, which has a fader alone and stays out of the scrolling strips', () => {
    const { container } = open();
    const main = container.querySelector<HTMLElement>('.vu-meter--main')!;
    expect(nameOf(main)).toBe('Main');
    expect(main.querySelectorAll('button')).toHaveLength(0);
    expect(main.querySelectorAll('[role="slider"]')).toHaveLength(1);
    expect(main.closest('.mixer-panel-scroll')).toBeNull();
    expect(container.querySelector('.mixer-panel')!.lastElementChild).toBe(
        main,
    );
});

test('says how to make a video track when there is none', () => {
    const { container, strips } = open([]);
    expect(strips()).toEqual([]);
    expect(container.textContent).toBe(
        'no video tracks — label a picture to show it: shape: $v.polygon(5)',
    );
});

test('mute and solo set the engine and write the label', async () => {
    const { button, muteSoloCalls, text } = open();
    await click(button('trail: Mute'));
    expect(button('trail: Mute').ariaPressed).toBe('true');
    expect(text()).toBe(SOURCE.replace('trail$1:', '_trail$1:'));
    await click(button('back: Solo'));
    expect(button('back: Solo').ariaPressed).toBe('true');
    expect(text()).toBe(
        SOURCE.replace('trail$1:', '_trail$1:').replace('back:', 'S_back:'),
    );
    expect(muteSoloCalls).toEqual([
        ['trail', true, undefined],
        ['back', undefined, true],
    ]);
});

test('dims the tracks the engine hides, whatever the buttons say', async () => {
    const { button, dimmed, engine } = open();
    expect(dimmed()).toEqual([]);
    engine.gates = { back: true, lead: true, show: false, trail: true };
    await click(button('back: Solo'));
    expect(dimmed()).toEqual(['show']);
    expect(button('show: Mute').ariaPressed).toBe('false');
});

test('a Ctrl/Cmd-click changes the code alone', async () => {
    const { button, dimmed, muteSoloCalls, text } = open();
    await click(button('back: Mute'), { metaKey: true });
    expect(text()).toBe(SOURCE.replace('back:', '_back:'));
    expect(button('back: Mute').ariaPressed).toBe('false');
    expect(button('back: Mute').dataset.codePressed).toBe('true');
    expect(muteSoloCalls).toEqual([]);
    expect(dimmed()).toEqual([]);
});

test('only a Ctrl/Cmd-click on a name goes to its label', () => {
    const { strips } = open();
    const name = strips()[1].querySelector('.vu-meter-label')!;
    const press = (init: MouseEventInit) =>
        act(
            () =>
                void name.dispatchEvent(
                    new MouseEvent('pointerdown', { bubbles: true, ...init }),
                ),
        );
    press({});
    expect(onJump).not.toHaveBeenCalled();
    press({ metaKey: true });
    expect(onJump.mock.calls).toEqual([['trail']]);
});

test('undo and redo work from a strip', () => {
    const { button } = open();
    button('back: Mute').focus();
    expect(runSurfaceCommand('undo', undefined)).toBe(true);
    expect(runSurfaceCommand('redo', undefined)).toBe(true);
    expect(onHistory.mock.calls).toEqual([['undo'], ['redo']]);
});
