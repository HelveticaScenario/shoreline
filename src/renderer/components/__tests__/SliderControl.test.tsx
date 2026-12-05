// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

import type { SliderView } from '../../app/controlBinding';
import { SliderControl } from '../controlPanel/SliderControl';

const SLIDER: SliderView = {
    argsStart: 8,
    callStart: 0,
    group: [],
    incomplete: false,
    label: 'cutoff',
    max: 1,
    min: 0,
    moduleId: null,
    synced: true,
    unit: 'number',
    value: 0.5,
    valueRange: { end: 21, start: 18 },
};

const onChange = vi.fn();
let input: HTMLInputElement;

/** Moves the thumb to the fraction `at` of the slider's travel. */
const move = (at: number) =>
    act(() => {
        // React hears of a value set on the element itself only as an event.
        Reflect.set(
            HTMLInputElement.prototype,
            'value',
            String(Math.round(at * Number(input.max))),
            input,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
const fire = (type: string) =>
    act(() => {
        input.dispatchEvent(new Event(type, { bubbles: true }));
    });
const phases = () => onChange.mock.calls.map(([, , phase]) => phase);

beforeEach(() => {
    onChange.mockReset();
    const container = mount(
        createElement(SliderControl, {
            onChange,
            onJump: vi.fn(),
            slider: SLIDER,
        }),
    );
    input = container.querySelector('input')!;
});

test.each(['pointerup', 'pointercancel', 'lostpointercapture', 'keyup'])(
    'a drag is committed once, at its %s',
    (end) => {
        fire('pointerdown');
        move(0.25);
        move(0.75);
        expect(phases()).toEqual(['move', 'move']);
        fire(end);
        fire('focusout');
        expect(phases()).toEqual(['move', 'move', 'commit']);
        expect(onChange.mock.lastCall).toEqual([0, 0.75, 'commit']);
    },
);

test('a press that moves nothing changes nothing', () => {
    fire('pointerdown');
    fire('pointerup');
    fire('keyup');
    fire('focusout');
    expect(onChange).not.toHaveBeenCalled();
});

test('a press commits what a drag that never ended left', () => {
    move(0.25);
    fire('pointerdown');
    expect(phases()).toEqual(['move', 'commit']);
});
