import { useSyncExternalStore } from 'react';
import { Keyboard } from 'lucide-react';
import { keyboardMidi } from '../keyboardMidi/useKeyboardMidi';

/** Toggles keyboard MIDI mode, showing the octave its keys play while on. */
export function KeyboardMidiButton() {
    const { active, octave } = useSyncExternalStore(
        keyboardMidi.subscribe,
        keyboardMidi.getState,
    );
    const octaveLabel = octave > 0 ? `+${octave}` : String(octave);
    return (
        <button
            className={`transport-keyboard-midi${active ? ' active' : ''}`}
            aria-pressed={active}
            aria-label="Computer keyboard MIDI"
            onClick={keyboardMidi.toggle}
            title={
                active
                    ? 'Playing the Computer Keyboard MIDI device: Z–/ and Q–] play notes, ← → shift the octave, Esc stops'
                    : 'Play the computer keyboard as a MIDI device ($midiCV)'
            }
        >
            <Keyboard size={13} strokeWidth={1.75} aria-hidden />
            {active && (
                <span className="transport-keyboard-midi-octave">
                    {octaveLabel}
                </span>
            )}
        </button>
    );
}
