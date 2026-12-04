// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { KeybindingOverride } from '../../../shared/ipcTypes';
import { mount } from '../../__tests__/mount';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';

vi.mock('../Sash.css', () => ({}));

import { Sash } from '../Sash';

const onSizeChange = vi.fn<(size: number | null) => void>();
let dispose: () => void = () => {};

beforeEach(() => {
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            disconnect() {}
        },
    );
    onSizeChange.mockClear();
});

afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
});

/** A sash on `axis` for a panel drawn 200 pixels long, holding the focus. */
function focusSash(axis: 'x' | 'y', overrides: KeybindingOverride[] = []) {
    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.getBoundingClientRect = () =>
        ({ height: 200, width: 200 }) as DOMRect;
    document.body.append(panel);
    const container = mount(
        createElement(Sash, {
            axis,
            className: '',
            grow: 1,
            label: 'Resize',
            max: () => 500,
            min: 100,
            onSizeChange,
            panelId: 'panel',
        }),
    );
    ({ dispose } = installKeymap(
        mergeKeymap(DEFAULT_KEYMAP, overrides, 'other'),
        window,
    ));
    act(() =>
        container.querySelector<HTMLElement>('[role=separator]')!.focus(),
    );
}

/** Presses `key` on the focused element; whether a binding took it. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        ...init,
    });
    act(() => {
        document.activeElement!.dispatchEvent(event);
    });
    return event.defaultPrevented;
}

describe('a focused sash', () => {
    test.each<
        [axis: 'x' | 'y', key: string, init: KeyboardEventInit, size: number]
    >([
        ['x', 'ArrowLeft', {}, 184],
        ['x', 'ArrowRight', {}, 216],
        ['x', 'ArrowRight', { shiftKey: true }, 264],
        ['y', 'ArrowUp', {}, 184],
        ['y', 'ArrowDown', { shiftKey: true }, 264],
        ['x', 'Home', {}, 100],
        ['x', 'End', {}, 500],
    ])('on %s moves with %s %j', (axis, key, init, size) => {
        focusSash(axis);
        expect(press(key, init)).toBe(true);
        expect(onSizeChange.mock.calls).toEqual([[size]]);
    });

    test('leaves the arrows across its axis alone', () => {
        focusSash('x');
        expect(press('ArrowUp')).toBe(false);
        expect(press('ArrowDown')).toBe(false);
        expect(onSizeChange).not.toHaveBeenCalled();
    });

    test('moves with keys of keybindings.json', () => {
        focusSash('x', [
            {
                args: { steps: 2 },
                command: 'shoreline.divider.moveRight',
                key: 'ctrl+alt+l',
            },
            { command: '-shoreline.divider.largest', key: 'end' },
        ]);
        expect(press('l', { altKey: true, code: 'KeyL', ctrlKey: true })).toBe(
            true,
        );
        expect(press('End')).toBe(false);
        expect(onSizeChange.mock.calls).toEqual([[232]]);
    });
});
