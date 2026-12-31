// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../../electronAPI', () => {
    const subscribe = () => () => {};
    const api = {
        menu: { setSaveEnabled: () => {} },
        platform: 'linux',
        syphon: { isSupported: async () => false },
    };
    return {
        default: new Proxy(api, {
            get: (_, key) =>
                String(key).startsWith('onMenu')
                    ? subscribe
                    : api[key as keyof typeof api],
        }),
    };
});
vi.mock('../KeyboardMidiButton', () => ({ KeyboardMidiButton: () => null }));

import {
    type AppCommandHandlers,
    useAppCommands,
} from '../../app/hooks/useAppCommands';
import { setTransport } from '../../app/transportStore';
import { executeCommand } from '../../keybindings/commands';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
import { TransportDisplay } from '../TransportDisplay';

const tapTempo = vi.fn();
let button: HTMLElement;
let keymap: { dispose: () => void };

function Header() {
    useAppCommands(true, { tapTempo } as unknown as AppCommandHandlers);
    return createElement(TransportDisplay);
}

beforeEach(() => {
    keymap = installKeymap(mergeKeymap(DEFAULT_KEYMAP, [], 'other'), window);
    button = mount(createElement(Header)).querySelector('.transport-tempo')!;
});
afterEach(() => {
    keymap.dispose();
    setTransport(null);
    tapTempo.mockClear();
});

const send = (event: Event) =>
    act(() => {
        button.dispatchEvent(event);
    });
const mouse = (type: string, init: MouseEventInit) =>
    new MouseEvent(type, { bubbles: true, ...init });

describe('tapping the tempo', () => {
    it('takes a press of the button once, when it goes down', () => {
        const press = mouse('pointerdown', { button: 0 });
        send(press);
        send(mouse('click', { detail: 1 }));
        expect(tapTempo.mock.calls).toEqual([[press.timeStamp]]);
    });

    it('takes a key on the button, and no other mouse button', () => {
        send(mouse('pointerdown', { button: 2 }));
        expect(tapTempo).not.toHaveBeenCalled();
        act(() => button.click());
        expect(tapTempo).toHaveBeenCalledOnce();
    });

    it('takes Enter held on the button once', () => {
        const enter = (repeat: boolean) =>
            new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                key: 'Enter',
                repeat,
            });
        const first = enter(false);
        const held = enter(true);
        send(first);
        send(held);
        // The browser clicks for each press that is not cancelled.
        expect(first.defaultPrevented).toBe(false);
        expect(held.defaultPrevented).toBe(true);
    });

    it('takes its shortcut, once however long it is held', () => {
        const key = (repeat: boolean) =>
            new KeyboardEvent('keydown', {
                bubbles: true,
                code: 'KeyT',
                ctrlKey: true,
                key: 'T',
                repeat,
                shiftKey: true,
            });
        const press = key(false);
        send(press);
        send(key(true));
        expect(tapTempo.mock.calls).toEqual([[press.timeStamp]]);
    });

    it('takes the command alone, as the palette runs it', () => {
        executeCommand('shoreline.tapTempo');
        expect(tapTempo.mock.calls).toEqual([[expect.any(Number)]]);
    });

    it('names its shortcut', () => {
        expect(button.title).toContain('Ctrl+Shift+T');
    });
});
