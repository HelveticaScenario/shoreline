// @vitest-environment jsdom

import { act } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount } from '../../__tests__/mount';
import type { MixerController } from '../MixerController';
import {
    type ControlGestureTarget,
    useControlGesture,
} from '../useControlGesture';

const target = {
    change: vi.fn(),
    commit: vi.fn(),
    reset: vi.fn(),
    revert: vi.fn(),
};
const edits = { cancelDrag: vi.fn(), setControlLock: vi.fn() };

function Control(props: Partial<ControlGestureTarget>) {
    const gesture = useControlGesture({
        ...target,
        control: 'pan',
        label: 'bass: Pan',
        locked: false,
        mixer: { edits } as unknown as MixerController,
        peerLocked: false,
        pointerValue: (e, press) => press.value + press.clientY - e.clientY,
        scale: { max: 5, min: -5, page: 1, step: 0.1 },
        trackKey: 'bass',
        value: 0,
        ...props,
    });
    return <div {...gesture} />;
}

/** Shows the control with `props` over the defaults. */
function show(props: Partial<ControlGestureTarget> = {}): HTMLElement {
    const slider = mount(<Control {...props} />).querySelector<HTMLElement>(
        '[role="slider"]',
    )!;
    slider.setPointerCapture = () => {};
    return slider;
}

function pointer(
    slider: HTMLElement,
    type: string,
    clientY: number,
    init: MouseEventInit = {},
): MouseEvent {
    const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientY,
        ...init,
    });
    act(() => void slider.dispatchEvent(event));
    return event;
}

/** Dispatches a key event; whether the control took it. */
function key(
    slider: HTMLElement,
    type: 'keydown' | 'keyup',
    name: string,
    init: KeyboardEventInit = {},
): boolean {
    const event = new KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        key: name,
        ...init,
    });
    act(() => void slider.dispatchEvent(event));
    return event.defaultPrevented;
}

beforeEach(() => vi.clearAllMocks());

describe('a drag', () => {
    test.each(['pointerup', 'pointercancel', 'lostpointercapture'])(
        'commits once, on %s',
        (type) => {
            const slider = show();
            pointer(slider, 'pointerdown', 100);
            pointer(slider, 'pointermove', 99);
            pointer(slider, 'pointermove', 98);
            expect(target.change.mock.calls).toEqual([
                [1, false],
                [2, false],
            ]);
            expect(target.commit).not.toHaveBeenCalled();
            pointer(slider, type, 98);
            pointer(slider, 'lostpointercapture', 98);
            pointer(slider, 'pointermove', 90);
            expect(target.commit.mock.calls).toEqual([[2, false]]);
            expect(target.change).toHaveBeenCalledTimes(2);
        },
    );

    test('holds the lock from the press to the release', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        expect(edits.setControlLock.mock.calls).toEqual([
            ['bass', 'pan', true],
        ]);
        pointer(slider, 'pointerup', 100);
        expect(edits.setControlLock).toHaveBeenLastCalledWith(
            'bass',
            'pan',
            false,
        );
    });

    test('that sets no value commits nothing', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        pointer(slider, 'pointermove', 100);
        pointer(slider, 'pointerup', 100);
        expect(target.commit).not.toHaveBeenCalled();
    });

    test('sets the value at the press where the control says so', () => {
        const slider = show({ pointerValue: () => 3.04, setsOnPress: true });
        pointer(slider, 'pointerdown', 100);
        expect(target.change.mock.calls).toEqual([[3, false]]);
        pointer(slider, 'pointerup', 100);
        expect(target.commit.mock.calls).toEqual([[3, false]]);
    });

    test('stays on the scale and its steps', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        pointer(slider, 'pointermove', 0);
        pointer(slider, 'pointermove', 98.77);
        expect(target.change.mock.calls).toEqual([
            [5, false],
            [1.2, false],
        ]);
    });

    test.each([true, false])(
        'is code-only as its press was (code-only: %s)',
        (codeOnly) => {
            const slider = show({ ghost: 2 });
            pointer(slider, 'pointerdown', 100, { ctrlKey: codeOnly });
            pointer(slider, 'pointermove', 99, { ctrlKey: !codeOnly });
            pointer(slider, 'pointerup', 99, { ctrlKey: !codeOnly });
            // Code-only, it continues from the code's value and takes no lock.
            const value = codeOnly ? 3 : 1;
            expect(target.change.mock.calls).toEqual([[value, codeOnly]]);
            expect(target.commit.mock.calls).toEqual([[value, codeOnly]]);
            expect(edits.setControlLock).toHaveBeenCalledTimes(
                codeOnly ? 0 : 2,
            );
        },
    );

    test.each<[string, MouseEventInit, Partial<ControlGestureTarget>]>([
        ['the left button', { button: 0 }, {}],
        ['the right button', { button: 2 }, {}],
        ['a control a peer holds', { button: 0 }, { peerLocked: true }],
    ])('leaves the cursor in the code: %s', (_, init, props) => {
        const editor = document.createElement('div');
        editor.className = 'monaco-editor';
        const code = editor.appendChild(document.createElement('textarea'));
        document.body.append(editor);
        code.focus();
        const press = pointer(show(props), 'pointerdown', 100, init);
        expect(press.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(code);
        editor.remove();
    });

    test.each([0, 2])(
        'takes the focus from outside the code (button %i)',
        (button) => {
            const outside = document.createElement('button');
            document.body.append(outside);
            outside.focus();
            const slider = show();
            pointer(slider, 'pointerdown', 100, { button });
            expect(document.activeElement).toBe(slider);
            outside.remove();
        },
    );

    test('is not started by the right button', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100, { button: 2 });
        pointer(slider, 'pointermove', 90);
        expect(target.change).not.toHaveBeenCalled();
    });

    test('keeps going whatever keys are pressed', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        key(slider, 'keydown', 'ArrowUp');
        key(slider, 'keyup', 'ArrowUp');
        expect(target.change).not.toHaveBeenCalled();
        pointer(slider, 'pointermove', 99);
        pointer(slider, 'pointerup', 99);
        expect(target.commit.mock.calls).toEqual([[1, false]]);
    });
});

describe('a peer that takes the control', () => {
    test('cancels the drag at once and for good', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        pointer(slider, 'pointermove', 99);
        show({ peerLocked: true });
        expect(edits.cancelDrag.mock.calls).toEqual([['bass', 'pan']]);
        show();
        pointer(slider, 'pointermove', 98);
        pointer(slider, 'pointerup', 98);
        expect(target.change).toHaveBeenCalledTimes(1);
        expect(target.commit).not.toHaveBeenCalled();
    });

    test('cancels a held key, whose repeats start nothing', () => {
        const slider = show();
        key(slider, 'keydown', 'ArrowUp');
        show({ peerLocked: true });
        expect(edits.cancelDrag).toHaveBeenCalledTimes(1);
        show();
        key(slider, 'keydown', 'ArrowUp', { repeat: true });
        key(slider, 'keyup', 'ArrowUp');
        expect(target.change).toHaveBeenCalledTimes(1);
        expect(target.commit).not.toHaveBeenCalled();
    });

    test('keeps it from being moved or reset', () => {
        const slider = show({ peerLocked: true });
        pointer(slider, 'pointerdown', 100);
        pointer(slider, 'pointermove', 90);
        pointer(slider, 'contextmenu', 90, { button: 2 });
        expect(key(slider, 'keydown', 'ArrowUp')).toBe(false);
        expect(target.change).not.toHaveBeenCalled();
        expect(target.reset).not.toHaveBeenCalled();
        expect(edits.setControlLock).not.toHaveBeenCalled();
    });
});

describe('the keys', () => {
    test.each([
        ['ArrowUp', 1.3],
        ['ArrowRight', 1.3],
        ['ArrowDown', 1.1],
        ['ArrowLeft', 1.1],
        ['PageUp', 2.2],
        ['PageDown', 0.2],
        ['Home', -5],
        ['End', 5],
    ])('%s', (name, value) => {
        const slider = show({ value: 1.2 });
        expect(key(slider, 'keydown', name)).toBe(true);
        key(slider, 'keyup', name);
        expect(target.change.mock.calls).toEqual([[value, false]]);
        expect(target.commit.mock.calls).toEqual([[value, false]]);
    });

    test('a held key is one commit', () => {
        const slider = show();
        key(slider, 'keydown', 'ArrowUp');
        key(slider, 'keydown', 'ArrowUp', { repeat: true });
        key(slider, 'keydown', 'ArrowUp', { repeat: true });
        expect(target.change.mock.calls.map(([value]) => value)).toEqual([
            0.1, 0.2, 0.3,
        ]);
        expect(target.commit).not.toHaveBeenCalled();
        key(slider, 'keyup', 'ArrowUp');
        expect(target.commit.mock.calls).toEqual([[0.3, false]]);
        expect(edits.setControlLock.mock.calls).toEqual([
            ['bass', 'pan', true],
            ['bass', 'pan', false],
        ]);
    });

    test('keys pressed over one another are one commit', () => {
        const slider = show();
        key(slider, 'keydown', 'ArrowUp');
        key(slider, 'keydown', 'PageUp');
        key(slider, 'keyup', 'ArrowUp');
        expect(target.commit).not.toHaveBeenCalled();
        key(slider, 'keyup', 'PageUp');
        expect(target.commit.mock.calls).toEqual([[1.1, false]]);
    });

    test('losing the focus commits a held key', () => {
        const slider = show();
        slider.focus();
        key(slider, 'keydown', 'ArrowUp');
        act(() => slider.blur());
        key(slider, 'keyup', 'ArrowUp');
        expect(target.commit.mock.calls).toEqual([[0.1, false]]);
    });

    test('a shortcut commits a held key and is left alone', () => {
        const slider = show();
        key(slider, 'keydown', 'ArrowUp');
        expect(key(slider, 'keydown', 'Meta', { metaKey: true })).toBe(false);
        expect(target.commit.mock.calls).toEqual([[0.1, false]]);
        expect(key(slider, 'keydown', 'ArrowUp', { metaKey: true })).toBe(
            false,
        );
        expect(target.change).toHaveBeenCalledTimes(1);
    });

    test('a control removed under a held key commits it', () => {
        key(show(), 'keydown', 'ArrowUp');
        unmount();
        expect(target.commit.mock.calls).toEqual([[0.1, false]]);
        expect(edits.setControlLock).toHaveBeenLastCalledWith(
            'bass',
            'pan',
            false,
        );
    });

    test('at the end of the scale commit nothing', () => {
        const slider = show({ value: 5 });
        key(slider, 'keydown', 'ArrowUp');
        key(slider, 'keyup', 'ArrowUp');
        expect(target.change).not.toHaveBeenCalled();
        expect(target.commit).not.toHaveBeenCalled();
    });

    test('step back onto the scale from a value past its end', () => {
        const slider = show({ value: 9 });
        key(slider, 'keydown', 'ArrowUp');
        expect(target.change).not.toHaveBeenCalled();
        key(slider, 'keydown', 'ArrowDown');
        expect(target.change.mock.calls).toEqual([[4.9, false]]);
    });
});

test('right-click resets, and with Ctrl or Cmd reverts the code', () => {
    const slider = show();
    pointer(slider, 'contextmenu', 0, { button: 2 });
    expect(target.reset).toHaveBeenCalledTimes(1);
    expect(target.revert).not.toHaveBeenCalled();
    pointer(slider, 'contextmenu', 0, { button: 2, metaKey: true });
    expect(target.reset).toHaveBeenCalledTimes(1);
    expect(target.revert).toHaveBeenCalledTimes(1);
});

describe('a contextmenu event that is no plain right-click', () => {
    test('is part of the Ctrl-drag whose press sends it on macOS', () => {
        const slider = show({ ghost: 2 });
        pointer(slider, 'pointerdown', 100, { ctrlKey: true });
        const menu = pointer(slider, 'contextmenu', 100, { ctrlKey: true });
        expect(menu.defaultPrevented).toBe(true);
        pointer(slider, 'pointermove', 99, { ctrlKey: true });
        pointer(slider, 'pointerup', 99, { ctrlKey: true });
        expect(target.revert).not.toHaveBeenCalled();
        expect(target.commit.mock.calls).toEqual([[3, true]]);
    });

    test('resets when the Menu key sends it', () => {
        const slider = show();
        pointer(slider, 'contextmenu', 0, { button: 0 });
        expect(target.reset).toHaveBeenCalledTimes(1);
    });

    test('of the right button during a drag resets nothing', () => {
        const slider = show();
        pointer(slider, 'pointerdown', 100);
        pointer(slider, 'contextmenu', 100, { button: 2 });
        expect(target.reset).not.toHaveBeenCalled();
    });
});

test.each([
    ['a reset', {}, target.reset],
    ['a revert', { metaKey: true }, target.revert],
] as const)('a held key is committed before %s', (_, init, action) => {
    const slider = show();
    key(slider, 'keydown', 'ArrowUp');
    pointer(slider, 'contextmenu', 0, init);
    key(slider, 'keyup', 'ArrowUp');
    expect(target.commit.mock.calls).toEqual([[0.1, false]]);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.invocationCallOrder[0]).toBeGreaterThan(
        target.commit.mock.invocationCallOrder[0],
    );
});

test('tells a screen reader its name, value and scale', () => {
    const slider = show({ value: 9, valueText: '+9' });
    expect(slider.getAttribute('aria-label')).toBe('bass: Pan');
    expect(slider.getAttribute('aria-valuemin')).toBe('-5');
    expect(slider.getAttribute('aria-valuemax')).toBe('5');
    expect(slider.getAttribute('aria-valuenow')).toBe('5');
    expect(slider.getAttribute('aria-valuetext')).toBe('+9');
    expect(slider.getAttribute('aria-disabled')).toBe('false');
    expect(slider.tabIndex).toBe(0);
});

test('a control a signal sets takes no input and no focus', () => {
    const slider = show({ locked: true });
    pointer(slider, 'pointerdown', 100);
    pointer(slider, 'pointermove', 90);
    key(slider, 'keydown', 'ArrowUp');
    pointer(slider, 'contextmenu', 0, { button: 2 });
    expect(target.change).not.toHaveBeenCalled();
    expect(target.reset).not.toHaveBeenCalled();
    expect(slider.getAttribute('aria-disabled')).toBe('true');
    expect(slider.hasAttribute('aria-valuenow')).toBe(false);
    expect(slider.tabIndex).toBe(-1);
});
