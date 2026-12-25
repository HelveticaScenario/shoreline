// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyboardMidi, type KeyboardMidi } from './keyboardMidi';
import { claimsKey, noteForKey } from './keyboardLayout';

type Sent = [note: number, velocity: number];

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
        expect(noteForKey('KeyA', 0)).toBeUndefined();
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
    let midi: KeyboardMidi;
    let uninstall: () => void;

    beforeEach(() => {
        sent = [];
        midi = createKeyboardMidi(async (...message) => {
            sent.push(message);
        });
        uninstall = midi.install();
    });

    afterEach(() => {
        uninstall();
        document.body.innerHTML = '';
    });

    it('plays nothing while off', () => {
        const event = press('KeyQ');
        expect(sent).toEqual([]);
        expect(event.defaultPrevented).toBe(false);
    });

    it('plays a note per key and ends it on release', () => {
        midi.setActive(true);
        const event = press('KeyQ');
        press('KeyQ', { repeat: true });
        release('KeyQ');
        expect(event.defaultPrevented).toBe(true);
        expect(sent).toEqual([
            [60, 100],
            [60, 0],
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
            [48, 100],
            [48, 0],
            [60, 100],
        ]);
    });

    it('ends a note two keys share when the last of them lifts', () => {
        midi.setActive(true);
        press('KeyQ');
        press('Comma');
        release('KeyQ');
        expect(sent).toEqual([[60, 100]]);
        release('Comma');
        expect(sent).toEqual([
            [60, 100],
            [60, 0],
        ]);
    });

    it('releases held notes when the page unloads', () => {
        midi.setActive(true);
        press('KeyQ');
        window.dispatchEvent(new Event('pagehide'));
        expect(sent).toEqual([
            [60, 100],
            [60, 0],
        ]);
    });

    it('leaves shortcuts with a modifier to the keymap', () => {
        midi.setActive(true);
        const event = press('KeyQ', { ctrlKey: true });
        expect(event.defaultPrevented).toBe(false);
        expect(sent).toEqual([]);
    });

    it('keeps the keys it plays from every later listener', () => {
        const later = vi.fn();
        window.addEventListener('keydown', later, { capture: true });
        midi.setActive(true);
        press('KeyQ');
        press('KeyA');
        window.removeEventListener('keydown', later, { capture: true });
        expect(later).toHaveBeenCalledTimes(1);
        expect(later.mock.calls[0][0].code).toBe('KeyA');
    });

    it('turns off on Escape and releases what it holds', () => {
        midi.setActive(true);
        press('KeyQ');
        press('Escape');
        expect(midi.getState().active).toBe(false);
        expect(sent.at(-1)).toEqual([60, 0]);
    });

    it('releases held notes when the window loses focus', () => {
        midi.setActive(true);
        press('KeyQ');
        window.dispatchEvent(new FocusEvent('blur'));
        release('KeyQ');
        expect(sent).toEqual([
            [60, 100],
            [60, 0],
        ]);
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

    it('keeps playing when the user clicks a slider', () => {
        const slider = document.createElement('input');
        slider.type = 'range';
        document.body.append(slider);
        midi.setActive(true);
        press('KeyQ');
        slider.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true }),
        );
        slider.focus();
        expect(midi.getState().active).toBe(true);
        expect(sent).toEqual([[60, 100]]);
    });

    it('lets a dialog text field type, and stays on for the palette to turn off', () => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const input = document.createElement('input');
        dialog.append(input);
        document.body.append(dialog);
        midi.setActive(true);
        input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        input.focus();
        const typed = press('KeyQ');
        expect(midi.getState().active).toBe(true);
        expect(typed.defaultPrevented).toBe(false);
        expect(sent).toEqual([]);

        input.blur();
        midi.toggle();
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
