/**
 * The computer keyboard's MIDI layout, by physical key (`KeyboardEvent.code`)
 * so it sits in the same place on every keyboard layout. Two tracker-style
 * rows: Z to / plays the lower octave and its black keys on the row above,
 * Q to ] plays the octave above that with its black keys on the digit row.
 */

/** Semitones above the lower row's C, per key. */
const NOTE_KEYS: Readonly<Record<string, number>> = {
    KeyZ: 0,
    KeyS: 1,
    KeyX: 2,
    KeyD: 3,
    KeyC: 4,
    KeyV: 5,
    KeyG: 6,
    KeyB: 7,
    KeyH: 8,
    KeyN: 9,
    KeyJ: 10,
    KeyM: 11,
    Comma: 12,
    KeyL: 13,
    Period: 14,
    Semicolon: 15,
    Slash: 16,

    KeyQ: 12,
    Digit2: 13,
    KeyW: 14,
    Digit3: 15,
    KeyE: 16,
    KeyR: 17,
    Digit5: 18,
    KeyT: 19,
    Digit6: 20,
    KeyY: 21,
    Digit7: 22,
    KeyU: 23,
    KeyI: 24,
    Digit9: 25,
    KeyO: 26,
    Digit0: 27,
    KeyP: 28,
    BracketLeft: 29,
    Equal: 30,
    BracketRight: 31,
};

export const SUSTAIN_KEY = 'Space';
export const OCTAVE_DOWN_KEY = 'ArrowLeft';
export const OCTAVE_UP_KEY = 'ArrowRight';
export const EXIT_KEY = 'Escape';

/** The lower row's C at octave 0: C3, an octave below 0 V. */
const BASE_NOTE = 48;
export const MIN_OCTAVE = -3;
export const MAX_OCTAVE = 4;
export const VELOCITY = 100;

/** Every key keyboard MIDI mode plays or acts on. */
export const KEYBOARD_MIDI_KEYS: ReadonlySet<string> = new Set([
    ...Object.keys(NOTE_KEYS),
    SUSTAIN_KEY,
    OCTAVE_DOWN_KEY,
    OCTAVE_UP_KEY,
    EXIT_KEY,
]);

/** The MIDI note `code` plays at `octave`, or null for a key that plays none. */
export function noteForKey(code: string, octave: number): number | null {
    const offset = NOTE_KEYS[code];
    if (offset === undefined) {
        return null;
    }
    const note = BASE_NOTE + octave * 12 + offset;
    return note >= 0 && note <= 127 ? note : null;
}

/**
 * Whether keyboard MIDI mode takes this press. A press with Ctrl, Alt, Meta
 * or Shift held is left to the keymap, so modified shortcuts keep working.
 */
export function claimsKey(event: KeyboardEvent): boolean {
    return (
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey &&
        KEYBOARD_MIDI_KEYS.has(event.code)
    );
}
