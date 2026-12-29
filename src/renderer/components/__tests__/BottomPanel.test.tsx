// @vitest-environment jsdom

import { act, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AppConfig } from '../../../shared/ipcTypes';
import { mount } from '../../__tests__/mount';
import { useBottomPanel } from '../../hooks/useBottomPanel';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
import { BottomBar } from '../BottomBar';
import { BottomPanel } from '../BottomPanel';

vi.mock('../DocsPanel', () => ({
    DocsPanel: ({ hidden }: { hidden: boolean }) => (
        <div data-panel="docs" hidden={hidden} />
    ),
}));

let keymap: { dispose: () => void };

beforeEach(() => {
    keymap = installKeymap(mergeKeymap(DEFAULT_KEYMAP, [], 'darwin'), window);
});

afterEach(() => keymap.dispose());

function App() {
    const [config, setConfig] = useState<AppConfig>({});
    const state = useBottomPanel(
        config,
        (partial) => setConfig((was) => ({ ...was, ...partial })),
        true,
    );
    return (
        <>
            <BottomPanel
                state={state}
                mixer={<div data-panel="mixer" />}
                videoMixer={<div data-panel="videoMixer" />}
            />
            <BottomBar
                tab={state.tab}
                onToggle={state.toggle}
                docsLocation={state.docs.location}
            />
        </>
    );
}

function open() {
    const container = mount(<App />);
    const section = container.querySelector('section')!;
    return {
        click: (name: string) =>
            act(() =>
                container
                    .querySelector<HTMLElement>(`button[aria-label="${name}"]`)!
                    .click(),
            ),
        /** The open panel's name, its content, and the buttons pressed. */
        shown: () => ({
            content: [
                ...section.querySelectorAll<HTMLElement>(
                    '[data-panel]:not([hidden])',
                ),
            ].map((panel) => panel.dataset.panel),
            name: section.hidden ? null : section.getAttribute('aria-label'),
            pressed: [
                ...container.querySelectorAll('button[aria-pressed="true"]'),
            ].map((button) => button.getAttribute('aria-label')),
        }),
    };
}

const showing = (name: string, content: string) => ({
    content: [content],
    name,
    pressed: [name],
});

const CLOSED = { content: [], name: null, pressed: [] };

test('one panel shows at a time, under its own name', () => {
    const { click, shown } = open();
    expect(shown()).toEqual(CLOSED);
    click('Audio Mixer');
    expect(shown()).toEqual(showing('Audio Mixer', 'mixer'));
    click('Video Mixer');
    expect(shown()).toEqual(showing('Video Mixer', 'videoMixer'));
    click('Docs');
    expect(shown()).toEqual(showing('Docs', 'docs'));
    click('Docs');
    expect(shown()).toEqual(CLOSED);
});

test.each([
    ['m', 'Audio Mixer', 'mixer'],
    ['b', 'Video Mixer', 'videoMixer'],
])('Cmd+Shift+%s toggles the %s', (key, name, content) => {
    const { shown } = open();
    const press = () =>
        act(
            () =>
                void window.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        cancelable: true,
                        code: `Key${key.toUpperCase()}`,
                        key: key.toUpperCase(),
                        metaKey: true,
                        shiftKey: true,
                    }),
                ),
        );
    press();
    expect(shown()).toEqual(showing(name, content));
    press();
    expect(shown()).toEqual(CLOSED);
});
