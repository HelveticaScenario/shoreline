/**
 * Keyboard MIDI mode: while it is on, the computer keyboard plays the engine's
 * `Computer Keyboard` MIDI device, which `$midiCV` and `$midiCC` hear like any
 * other. It takes only unmodified presses of its own keys, ahead of the
 * keymap, so every shortcut with a modifier keeps working.
 */
import {
    EXIT_KEY,
    KEYBOARD_MIDI_KEYS,
    MAX_OCTAVE,
    MIN_OCTAVE,
    OCTAVE_DOWN_KEY,
    OCTAVE_UP_KEY,
    SUSTAIN_KEY,
    VELOCITY,
    claimsKey,
    noteForKey,
} from './keyboardLayout';

const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL_CHANGE = 0xb0;
const SUSTAIN_CC = 64;

export interface KeyboardMidiSender {
    send(status: number, data1: number, data2: number): Promise<unknown>;
    /** Releases every note the engine holds for the keyboard device. */
    release(): Promise<unknown>;
}

export interface KeyboardMidiState {
    active: boolean;
    octave: number;
}

export interface KeyboardMidi {
    getState: () => KeyboardMidiState;
    subscribe: (listener: () => void) => () => void;
    setActive: (active: boolean) => void;
    toggle: () => void;
    /** Whether the mode takes this keydown, so the keymap must leave it. */
    claims: (event: KeyboardEvent) => boolean;
    /** Listens for the mode's keys on `target`; returns the teardown. */
    install: (target: Window) => () => void;
}

/**
 * Whether focus on `target` means typing: a text field, or anywhere in a
 * Monaco editor, whose EditContext input is a plain focusable `div`.
 */
function isEditable(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            target.closest('.monaco-editor') !== null)
    );
}

export function createKeyboardMidi(sender: KeyboardMidiSender): KeyboardMidi {
    let state: KeyboardMidiState = { active: false, octave: 0 };
    const listeners = new Set<() => void>();
    /** The note each held key started, so octave shifts never strand one. */
    const held = new Map<string, number>();
    let sustaining = false;
    /** Whether a click or unclaimed key came since the mode turned on. */
    let userActed = false;

    const report = (error: unknown) =>
        console.error('[keyboard MIDI] failed to send:', error);
    const send = (status: number, data1: number, data2: number) =>
        void sender.send(status, data1, data2).catch(report);

    const update = (next: Partial<KeyboardMidiState>) => {
        state = { ...state, ...next };
        for (const listener of listeners) {
            listener();
        }
    };

    const releaseAll = () => {
        if (sustaining) {
            sustaining = false;
            send(CONTROL_CHANGE, SUSTAIN_CC, 0);
        }
        if (held.size > 0) {
            held.clear();
            void sender.release().catch(report);
        }
    };

    const setActive = (active: boolean) => {
        if (active === state.active) {
            return;
        }
        if (active) {
            userActed = false;
            // Keys go to the page, not the editor or a focused button.
            const focused = document.activeElement;
            if (focused instanceof HTMLElement) {
                focused.blur();
            }
        } else {
            releaseAll();
        }
        update({ active });
    };

    const claims = (event: KeyboardEvent) => state.active && claimsKey(event);

    const onKeyDown = (event: KeyboardEvent) => {
        if (!claims(event)) {
            userActed = true;
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) {
            return;
        }
        switch (event.code) {
            case EXIT_KEY:
                setActive(false);
                return;
            case OCTAVE_DOWN_KEY:
                update({ octave: Math.max(MIN_OCTAVE, state.octave - 1) });
                return;
            case OCTAVE_UP_KEY:
                update({ octave: Math.min(MAX_OCTAVE, state.octave + 1) });
                return;
            case SUSTAIN_KEY:
                if (!sustaining) {
                    sustaining = true;
                    send(CONTROL_CHANGE, SUSTAIN_CC, 127);
                }
                return;
        }
        const note = noteForKey(event.code, state.octave);
        if (note === null || held.has(event.code)) {
            return;
        }
        held.set(event.code, note);
        send(NOTE_ON, note, VELOCITY);
    };

    // A release ends its note whatever modifiers are down by then.
    const onKeyUp = (event: KeyboardEvent) => {
        if (!state.active || !KEYBOARD_MIDI_KEYS.has(event.code)) {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        const note = held.get(event.code);
        if (note !== undefined) {
            held.delete(event.code);
            send(NOTE_OFF, note, 0);
        } else if (event.code === SUSTAIN_KEY && sustaining) {
            sustaining = false;
            send(CONTROL_CHANGE, SUSTAIN_CC, 0);
        }
    };

    const onPointerDown = () => {
        userActed = true;
    };

    // Moving into the editor or any other text field ends the mode. Focus the
    // app moves there by itself, like a closing dialog handing it back, is
    // dropped instead, so the keys keep playing.
    const onFocusIn = (event: FocusEvent) => {
        if (!state.active || !isEditable(event.target)) {
            return;
        }
        if (userActed) {
            setActive(false);
        } else {
            (event.target as HTMLElement).blur();
        }
    };

    // Key releases made while the window is in the background never arrive.
    const onBlur = () => releaseAll();

    return {
        getState: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        setActive,
        toggle: () => setActive(!state.active),
        claims,
        install: (target) => {
            target.addEventListener('keydown', onKeyDown, { capture: true });
            target.addEventListener('keyup', onKeyUp, { capture: true });
            target.addEventListener('focusin', onFocusIn, { capture: true });
            target.addEventListener('pointerdown', onPointerDown, {
                capture: true,
            });
            target.addEventListener('blur', onBlur);
            return () => {
                target.removeEventListener('keydown', onKeyDown, {
                    capture: true,
                });
                target.removeEventListener('keyup', onKeyUp, { capture: true });
                target.removeEventListener('focusin', onFocusIn, {
                    capture: true,
                });
                target.removeEventListener('pointerdown', onPointerDown, {
                    capture: true,
                });
                target.removeEventListener('blur', onBlur);
                setActive(false);
            };
        },
    };
}
