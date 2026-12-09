// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyboardMidi, type KeyboardMidi } from './keyboardMidi';
import { claimsKey, noteForKey } from './keyboardLayout';

type Sent = [number, number, number];

function press(code: string, init: KeyboardEventInit = {}) {
    const down = new KeyboardEvent('keydown', {
        code,
        bubbles: true,
        cancelable: true,
        ...init,
    });
    window.dispatchEvent(down);
    return down;
}

function release(code: string, init: KeyboardEventInit = {}) {
    window.dispatchEvent(
        new KeyboardEvent('keyup', { code, bubbles: true, ...init }),
    );
}

describe('keyboard layout', () => {
    it('plays two tracker rows an octave apart from C3', () => {
        expect(noteForKey('KeyZ', 0)).toBe(48);
        expect(noteForKey('KeyS', 0)).toBe(49);
        expect(noteForKey('KeyQ', 0)).toBe(60);
        expect(noteForKey('Comma', 0)).toBe(60);
        expect(noteForKey('BracketRight', 0)).toBe(79);
        expect(noteForKey('KeyQ', 1)).toBe(72);
        expect(noteForKey('KeyA', 0)).toBeNull();
    });

    it('plays no note outside the MIDI range', () => {
        expect(noteForKey('KeyZ', -5)).toBeNull();
        expect(noteForKey('BracketRight', 5)).toBeNull();
    });

    it('leaves every press with a modifier to the keymap', () => {
        const event = (init: KeyboardEventInit) =>
            new KeyboardEvent('keydown', { code: 'KeyQ', ...init });
        expect(claimsKey(event({}))).toBe(true);
        expect(claimsKey(event({ ctrlKey: true }))).toBe(false);
        expect(claimsKey(event({ metaKey: true }))).toBe(false);
        expect(claimsKey(event({ altKey: true }))).toBe(false);
        expect(claimsKey(event({ shiftKey: true }))).toBe(false);
        expect(claimsKey(new KeyboardEvent('keydown', { code: 'KeyA' }))).toBe(
            false,
        );
    });
});

describe('keyboard MIDI mode', () => {
    let sent: Sent[];
    let releases: number;
    let midi: KeyboardMidi;
    let uninstall: () => void;

    beforeEach(() => {
        sent = [];
        releases = 0;
        midi = createKeyboardMidi({
            send: async (...message) => {
                sent.push(message);
            },
            release: async () => {
                releases += 1;
            },
        });
        uninstall = midi.install(window);
    });

    afterEach(() => {
        uninstall();
        document.body.innerHTML = '';
    });

    it('plays nothing while off', () => {
        const event = press('KeyQ');
        expect(sent).toEqual([]);
        expect(event.defaultPrevented).toBe(false);
        expect(midi.claims(event)).toBe(false);
    });

    it('plays a note per key and ends it on release', () => {
        midi.setActive(true);
        const event = press('KeyQ');
        press('KeyQ', { repeat: true });
        release('KeyQ');
        expect(event.defaultPrevented).toBe(true);
        expect(sent).toEqual([
            [0x90, 60, 100],
            [0x80, 60, 0],
        ]);
    });

    it('ends a note at the pitch it started after an octave shift', () => {
        midi.setActive(true);
        press('KeyZ');
        press('ArrowRight');
        release('KeyZ');
        press('KeyZ');
        expect(midi.getState().octave).toBe(1);
        expect(sent).toEqual([
            [0x90, 48, 100],
            [0x80, 48, 0],
            [0x90, 60, 100],
        ]);
    });

    it('holds the sustain pedal while Space is down', () => {
        midi.setActive(true);
        press('Space');
        release('Space');
        expect(sent).toEqual([
            [0xb0, 64, 127],
            [0xb0, 64, 0],
        ]);
    });

    it('leaves shortcuts with a modifier to the keymap', () => {
        midi.setActive(true);
        const event = press('KeyQ', { ctrlKey: true });
        expect(event.defaultPrevented).toBe(false);
        expect(midi.claims(event)).toBe(false);
        expect(sent).toEqual([]);
    });

    it('turns off on Escape and releases what it holds', () => {
        midi.setActive(true);
        press('KeyQ');
        press('Space');
        press('Escape');
        expect(midi.getState().active).toBe(false);
        expect(sent.at(-1)).toEqual([0xb0, 64, 0]);
        expect(releases).toBe(1);
    });

    it('releases held notes when the window loses focus', () => {
        midi.setActive(true);
        press('KeyQ');
        window.dispatchEvent(new FocusEvent('blur'));
        expect(releases).toBe(1);
        expect(midi.getState().active).toBe(true);
    });

    it('turns off when the user clicks into a text field', () => {
        const input = document.createElement('textarea');
        document.body.append(input);
        midi.setActive(true);
        input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        input.focus();
        expect(midi.getState().active).toBe(false);
    });

    it('drops focus the app hands back to a text field by itself', () => {
        const input = document.createElement('textarea');
        document.body.append(input);
        midi.setActive(true);
        input.focus();
        expect(midi.getState().active).toBe(true);
        expect(document.activeElement).not.toBe(input);
    });

    it('turns off when the user clicks back into the editor', () => {
        const editor = document.createElement('div');
        editor.className = 'monaco-editor';
        const input = document.createElement('div');
        input.tabIndex = 0;
        editor.append(input);
        document.body.append(editor);
        input.focus();
        midi.setActive(true);
        expect(document.activeElement).not.toBe(input);

        input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        input.focus();
        expect(midi.getState().active).toBe(false);
        expect(document.activeElement).toBe(input);
    });

    it('takes the focus off the editor when turned on', () => {
        const input = document.createElement('textarea');
        document.body.append(input);
        input.focus();
        midi.setActive(true);
        expect(document.activeElement).not.toBe(input);
    });

    it('notifies subscribers of each change', () => {
        const listener = vi.fn();
        midi.subscribe(listener);
        midi.toggle();
        press('ArrowLeft');
        midi.toggle();
        expect(listener).toHaveBeenCalledTimes(3);
        expect(midi.getState()).toEqual({ active: false, octave: -1 });
    });
});
