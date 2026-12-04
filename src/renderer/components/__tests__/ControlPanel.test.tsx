// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

import { ControlPanel } from '../ControlPanel';

const onHistory = vi.fn();
let button: HTMLButtonElement;

beforeEach(() => {
    onHistory.mockReset();
    const container = mount(
        createElement(ControlPanel, {
            buttons: [],
            groups: [
                {
                    argsStart: 8,
                    callStart: 0,
                    collapsed: false,
                    collapsible: true,
                    group: [],
                    label: 'filter',
                } as never,
            ],
            onButtonChange: vi.fn(),
            onGroupToggle: vi.fn(),
            onHistory,
            onJump: vi.fn(),
            onSliderChange: vi.fn(),
            sliders: [],
        }),
    );
    button = container.querySelector('button')!;
});

/** Presses `key` on a control with the platform's Cmd or Ctrl. */
function press(key: string, modifiers: KeyboardEventInit = {}): boolean {
    const mac = /Mac/.test(navigator.platform);
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: !mac,
        key,
        metaKey: mac,
        ...modifiers,
    });
    act(() => void button.dispatchEvent(event));
    return event.defaultPrevented;
}

test.each([
    ['undo', 'z', {}],
    ['redo', 'Z', { shiftKey: true }],
    ['redo', 'y', {}],
])('%s from a control that has the focus', (command, key, modifiers) => {
    expect(press(key, modifiers)).toBe(true);
    expect(onHistory.mock.calls).toEqual([[command]]);
});

test('other keys are left alone', () => {
    expect(press('z', { altKey: true })).toBe(false);
    expect(press('z', { ctrlKey: false, metaKey: false })).toBe(false);
    expect(press('c')).toBe(false);
    expect(onHistory).not.toHaveBeenCalled();
});
