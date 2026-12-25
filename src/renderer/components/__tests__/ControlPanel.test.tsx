// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { KeybindingOverride } from '../../../shared/ipcTypes';
import { mount } from '../../__tests__/mount';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
import { setSessionSnapshot } from '../../session/sessionBridge';

import { ControlPanel } from '../ControlPanel';

const onHistory = vi.fn();
let button: HTMLButtonElement;
let disposeKeymap = () => {};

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
    button.focus();
});

afterEach(() => disposeKeymap());

/** Installs the default keys on `platform`, with the user's `overrides`. */
function install(
    platform: 'darwin' | 'other',
    overrides: KeybindingOverride[] = [],
): void {
    disposeKeymap = installKeymap(
        mergeKeymap(DEFAULT_KEYMAP, overrides, platform),
        window,
    ).dispose;
}

/** Presses `key` on the focused control; whether a binding took it. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        ...init,
    });
    act(() => void button.dispatchEvent(event));
    return event.defaultPrevented;
}

test.each([
    ['darwin', 'undo', 'z', { metaKey: true }],
    ['darwin', 'redo', 'Z', { metaKey: true, shiftKey: true }],
    ['other', 'undo', 'z', { ctrlKey: true }],
    ['other', 'redo', 'Z', { ctrlKey: true, shiftKey: true }],
    ['other', 'redo', 'y', { ctrlKey: true }],
] as const)(
    'on %s, %s from a control that has the focus',
    (platform, command, key, modifiers) => {
        install(platform);
        expect(press(key, modifiers)).toBe(true);
        expect(onHistory.mock.calls).toEqual([[command]]);
    },
);

test('Cmd+Y does not redo on macOS', () => {
    install('darwin');
    expect(press('y', { metaKey: true })).toBe(false);
    expect(onHistory).not.toHaveBeenCalled();
});

test('a shortcut of the user undoes and redoes here too', () => {
    install('darwin', [
        { command: 'undo', key: 'ctrl+shift+u' },
        { command: 'redo', key: 'cmd+y' },
    ]);
    expect(press('U', { ctrlKey: true, shiftKey: true })).toBe(true);
    expect(press('y', { metaKey: true })).toBe(true);
    expect(onHistory.mock.calls).toEqual([['undo'], ['redo']]);
});

test('other keys are left alone', () => {
    install('darwin');
    expect(press('z', { altKey: true, metaKey: true })).toBe(false);
    expect(press('z')).toBe(false);
    expect(press('c', { metaKey: true })).toBe(false);
    expect(onHistory).not.toHaveBeenCalled();
});

test('disables a slider and shows the controlling peer badge when locked by another peer', () => {
    act(() => {
        setSessionSnapshot({
            clockOffsetMs: 0,
            controlLocks: {
                'main.sl': {
                    'slider:Cutoff': {
                        bufferPath: 'main.sl',
                        controlId: 'slider:Cutoff',
                        peerId: 'peer-2',
                        since: Date.now(),
                    },
                },
            },
            fileTree: [],
            hostName: 'Host',
            peers: [
                { color: '#5ec2f2', id: 'peer-1', name: 'Host', role: 'host' },
                {
                    color: '#f29d5e',
                    id: 'peer-2',
                    name: 'Alice',
                    role: 'guest',
                },
            ],
            role: 'host',
            roomCode: 'TEST',
            selfId: 'peer-1',
            selfName: 'Host',
            status: 'connected',
            workspaceRoot: '/workspace',
        });
    });
    try {
        const onSliderLockChange = vi.fn();
        const container = mount(
            createElement(ControlPanel, {
                buttons: [],
                groups: [],
                onButtonChange: vi.fn(),
                onGroupToggle: vi.fn(),
                onHistory: vi.fn(),
                onJump: vi.fn(),
                onSliderChange: vi.fn(),
                onSliderLockChange,
                sessionBufferPath: 'main.sl',
                sliders: [
                    {
                        argsStart: 7,
                        callStart: 0,
                        group: [],
                        incomplete: false,
                        label: 'Cutoff',
                        max: 5,
                        min: 0,
                        moduleId: '__slider_Cutoff',
                        synced: true,
                        unit: 'number',
                        value: 2,
                        valueRange: { end: 20, start: 19 },
                    },
                ],
            }),
        );
        const input = container.querySelector<HTMLInputElement>(
            'input[type="range"]',
        )!;
        expect(input.disabled).toBe(true);
        expect(
            container.querySelector('.slider-control.locked'),
        ).not.toBeNull();
        expect(container.querySelector('.slider-lock-badge')?.textContent).toBe(
            'Alice',
        );
    } finally {
        act(() => {
            setSessionSnapshot({
                clockOffsetMs: 0,
                fileTree: [],
                hostName: null,
                peers: [],
                role: null,
                roomCode: null,
                selfId: null,
                selfName: '',
                status: 'disconnected',
                workspaceRoot: null,
            });
        });
    }
});
