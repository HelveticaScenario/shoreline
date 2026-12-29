// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { stubFrames } from '../../app/__tests__/stubFrames';
import {
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import { mixerOn, track } from '../../mixer/__tests__/mixerHarness';
import { VideoMixerPanel } from '../VideoMixerPanel';
import { VuMeterPanel } from '../VuMeterPanel';
import './onScreen';

beforeEach(() => {
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            disconnect() {}
        },
    );
    HTMLCanvasElement.prototype.getContext = () => null;
    stubFrames();
});

/** `dot` plays into `inner`, which plays into `outer` beside `ring`; nothing
 *  plays into `empty`. */
const PLACES = {
    dot: { group: 'inner' },
    back: {},
    outer: { isGroup: true },
    ring: { group: 'outer' },
    inner: { group: 'outer', isGroup: true },
    empty: { isGroup: true },
};

const PANELS = {
    sound: {
        Panel: VuMeterPanel,
        outputs: Object.entries(PLACES).map(([key, place]) =>
            track(key, place),
        ),
        strips: [],
    },
    video: {
        Panel: VideoMixerPanel,
        outputs: [],
        strips: [
            ...Object.entries(PLACES).map(([key, place]) =>
                videoTrack(key, { ...place, picture: key === 'back' ? 0 : 1 }),
            ),
            videoMain(1),
        ],
    },
};

const STRIP = '.vu-meter:not(.vu-meter--main)';

function open(kind: keyof typeof PANELS) {
    const { Panel, outputs, strips } = PANELS[kind];
    const { mixer } = mixerOn('', outputs, strips);
    const container = mount(
        createElement(Panel, { mixer, onHistory: vi.fn(), onJump: vi.fn() }),
    );
    const keyOf = ({ dataset }: HTMLElement) =>
        dataset.vuKey ?? dataset.videoKey!;
    const keys = (selector: string) =>
        [...container.querySelectorAll<HTMLElement>(selector)].map(keyOf);
    const strip = (key: string) =>
        [...container.querySelectorAll<HTMLElement>(STRIP)].find(
            (each) => keyOf(each) === key,
        )!;
    return {
        keys,
        mixer,
        strip,
        /** Folds the group `key`, or unfolds it. */
        fold: (key: string) =>
            act(() =>
                strip(key)
                    .querySelector<HTMLElement>('.vu-group-fold')!
                    .click(),
            ),
    };
}

const IN_ORDER = ['back', 'outer', 'ring', 'inner', 'dot', 'empty'];

test.each(['sound', 'video'] as const)(
    'the %s mixer shows the tracks of a group beside it, and folds them away',
    (kind) => {
        const { fold, keys, strip } = open(kind);
        expect(keys(STRIP)).toEqual(IN_ORDER);
        expect(keys(`[data-vu-group="outer"] ${STRIP}`)).toEqual([
            'outer',
            'ring',
            'inner',
            'dot',
        ]);
        expect(keys(`[data-vu-group="inner"] ${STRIP}`)).toEqual([
            'inner',
            'dot',
        ]);
        const foldable = IN_ORDER.filter((key) =>
            strip(key).querySelector('.vu-group-fold'),
        );
        expect(foldable).toEqual(['outer', 'inner', 'empty']);

        fold('outer');
        expect(keys(STRIP)).toEqual(['back', 'outer', 'empty']);
        fold('outer');
        expect(keys(STRIP)).toEqual(IN_ORDER);
    },
);

test.each(['sound', 'video'] as const)(
    'the %s mixer dims every track inside a group that is closed',
    (kind) => {
        const { keys, mixer } = open(kind);
        const dimmed = () => keys('.vu-meter--suppressed');
        const close = (key: string) =>
            act(() =>
                mixer.store.setGates({ [key]: false }, mixer.store.commitCount),
            );
        expect(dimmed()).toEqual([]);
        close('outer');
        expect(dimmed()).toEqual(['outer', 'ring', 'inner', 'dot']);
        close('dot');
        expect(dimmed()).toEqual(['dot']);
    },
);

test('sound tracks keep their number while a group before them is folded', () => {
    const { fold, strip } = open('sound');
    const numbers = (shown: string[]) =>
        shown.map(
            (key) => strip(key).querySelector('.vu-btn-mute')!.textContent,
        );
    expect(numbers(IN_ORDER)).toEqual(['1', '2', '3', '4', '5', '6']);
    fold('outer');
    expect(numbers(['back', 'outer', 'empty'])).toEqual(['1', '2', '6']);
});

test('a video strip in a group names the group, whose own strip has the number', () => {
    const { strip } = open('video');
    const header = (key: string) =>
        strip(key).querySelector<HTMLElement>('.vu-meter-header')!;
    expect(header('dot').title).toContain('dot (group inner)');
    expect(header('dot').textContent).toBe('dot');
    expect(header('outer').title).toContain('outer (picture 1)');
    expect(header('outer').textContent).toBe('▾outer$1');
});
