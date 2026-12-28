// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { registerCommand, unregisterCommand } from '../../keybindings/commands';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
import { createKeyboardMidi } from '../../keyboardMidi/keyboardMidi';
import {
    mixerOn,
    OTHER_SOURCE,
    track,
} from '../../mixer/__tests__/mixerHarness';
import { VuMeterPanel } from '../VuMeterPanel';

const SOURCE = "lead: $sine('c4')\nverb: $bus()\n";
const COMMAND = 'test.mixer.boundKey';

const disposers: Array<() => void> = [];
const onHistory = vi.fn();

beforeEach(() => {
    onHistory.mockReset();
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            disconnect() {}
        },
    );
    // Tall enough for a strip to show its knobs.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 0, 100, 400),
    );
    HTMLCanvasElement.prototype.getContext = () => null;
    stubFrames();
});

afterEach(() => {
    for (const dispose of disposers.splice(0)) {
        dispose();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function open(over: Parameters<typeof track>[1] = {}) {
    const harness = mixerOn(SOURCE, [
        track('lead', {
            sends: [
                { bus: 'verb', locked: false, moduleId: 'send-1', value: 0 },
            ],
            ...over,
        }),
        track('verb', { isBus: true }),
    ]);
    const container = mount(
        createElement(VuMeterPanel, {
            mixer: harness.mixer,
            onHistory,
            onJump: vi.fn(),
        }),
    );
    const slider = (label: string) =>
        container.querySelector<HTMLElement>(
            `[role="slider"][aria-label="${label}"]`,
        )!;
    return { ...harness, slider };
}

/** Presses and releases a key on `target`; whether anything took it. */
function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
    const down = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: key,
        key,
        ...init,
    });
    act(() => void target.dispatchEvent(down));
    act(
        () =>
            void target.dispatchEvent(
                new KeyboardEvent('keyup', {
                    bubbles: true,
                    code: key,
                    key,
                    ...init,
                }),
            ),
    );
    return down.defaultPrevented;
}

function installKeys(overrides: Parameters<typeof mergeKeymap>[1] = []) {
    disposers.push(
        installKeymap(mergeKeymap(DEFAULT_KEYMAP, overrides, 'darwin'), window)
            .dispose,
    );
}

test('the fader reads and moves in dB', () => {
    const { mixer, slider, text } = open();
    const fader = slider('lead: Gain');
    expect(fader.getAttribute('aria-valuenow')).toBe('0');
    expect(fader.getAttribute('aria-valuetext')).toBe('0 dB');
    expect(press(fader, 'PageDown')).toBe(true);
    expect(fader.getAttribute('aria-valuetext')).toBe('-6 dB');
    expect(mixer.store.output('lead')?.gain.value).toBe(4.5);
    expect(text()).toBe(
        "lead: $sine('c4').track({ gain: 4.5 })\nverb: $bus()\n",
    );
    press(fader, 'Home');
    expect(fader.getAttribute('aria-valuetext')).toBe('-∞ dB');
    expect(mixer.store.output('lead')?.gain.value).toBe(0);
    press(fader, 'ArrowUp');
    expect(fader.getAttribute('aria-valuetext')).toBe('-59.5 dB');
});

test.each([
    [0.5, '0.5 dB'],
    [2, '2 dB'],
    [3.5, '3.5 dB'],
    [5, '5 dB'],
])('the fader set %s dB up reads %s', (db, text) => {
    const { mixer, slider } = open();
    act(() => mixer.gain.change('lead', db, false));
    expect(slider('lead: Gain').getAttribute('aria-valuetext')).toBe(text);
});

test('the pan knob and the send dials move by their steps', () => {
    const { mixer, slider } = open();
    press(slider('lead: Pan'), 'ArrowLeft');
    expect(mixer.store.output('lead')?.pan?.value).toBe(-0.1);
    press(slider('lead: Send to verb'), 'PageUp');
    press(slider('lead: Send to verb'), 'ArrowUp');
    expect(mixer.store.output('lead')?.sends?.[0].value).toBe(0.51);
});

test('a held key is one undo step', () => {
    const { model, slider, text } = open();
    const pan = slider('lead: Pan');
    const down = (repeat: boolean) =>
        act(
            () =>
                void pan.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        bubbles: true,
                        key: 'ArrowRight',
                        repeat,
                    }),
                ),
        );
    down(false);
    down(true);
    press(pan, 'ArrowRight', { repeat: true });
    expect(text()).toBe(
        "lead: $sine('c4').track({ pan: 0.3 })\nverb: $bus()\n",
    );
    void model.undo();
    expect(text()).toBe(SOURCE);
});

test('a fader a signal sets takes no focus', () => {
    const { slider } = open({
        gain: { locked: true, moduleId: null, value: null },
    });
    const fader = slider('lead: Gain');
    expect(fader.getAttribute('aria-disabled')).toBe('true');
    expect(fader.tabIndex).toBe(-1);
});

test('undo and redo work from a control', () => {
    installKeys();
    const pan = open().slider('lead: Pan');
    pan.focus();
    press(pan, 'z', { metaKey: true });
    press(pan, 'Z', { metaKey: true, shiftKey: true });
    expect(onHistory.mock.calls).toEqual([['undo'], ['redo']]);
});

test('undo and redo leave the file the editor shows alone when the tracks are in another', () => {
    installKeys();
    const { docText, model, other, showOther, slider, text } = open();
    showOther();
    other.type(0, '// mine\n');
    const pan = slider('lead: Pan');
    pan.focus();
    press(pan, 'ArrowRight');
    const moved = "lead: $sine('c4').track({ pan: 0.1 })\nverb: $bus()\n";
    expect(text()).toBe(moved);
    press(pan, 'z', { metaKey: true });
    expect(text()).toBe(SOURCE);
    expect(docText()).toBe(SOURCE);
    press(pan, 'Z', { metaKey: true, shiftKey: true });
    expect(text()).toBe(moved);
    model.dispose();
    press(pan, 'z', { metaKey: true });
    expect(other.text()).toBe(`// mine\n${OTHER_SOURCE}`);
    expect(onHistory).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(pan);
});

test('no default shortcut takes the keys of a control', () => {
    installKeys();
    const { slider, calls } = open();
    const pan = slider('lead: Pan');
    pan.focus();
    for (const key of [
        'ArrowUp',
        'ArrowRight',
        'ArrowDown',
        'ArrowLeft',
        'PageUp',
        'PageDown',
        'Home',
        'End',
    ]) {
        expect(press(pan, key)).toBe(true);
    }
    expect(calls).toHaveLength(8);
});

test('a key bound to a command runs it and leaves the control alone', () => {
    const run = vi.fn();
    registerCommand(COMMAND, run, { label: 'Bound' });
    disposers.push(() => unregisterCommand(COMMAND));
    installKeys([{ command: COMMAND, key: 'up' }]);
    const { slider, calls } = open();
    const pan = slider('lead: Pan');
    pan.focus();
    press(pan, 'ArrowUp');
    expect(run).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
});

test('a key keyboard MIDI mode takes never reaches a control', () => {
    const sendNote = vi.fn(() => Promise.resolve());
    const midi = createKeyboardMidi(sendNote);
    disposers.push(midi.install());
    midi.setActive(true);
    const { slider, calls } = open();
    const pan = slider('lead: Pan');
    pan.focus();
    press(pan, 'ArrowRight');
    expect(midi.getState().octave).toBe(1);
    expect(calls).toEqual([]);
    press(pan, 'ArrowUp');
    expect(calls).toHaveLength(1);
    expect(sendNote).not.toHaveBeenCalled();
});
