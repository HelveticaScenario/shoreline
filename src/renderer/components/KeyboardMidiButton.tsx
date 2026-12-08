import { Keyboard } from 'lucide-react';
import { useKeyboardMidiState } from '../keyboardMidi/useKeyboardMidi';

/** Toggles keyboard MIDI mode, showing the octave its keys play while on. */
export function KeyboardMidiButton() {
    const { active, octave, toggle } = useKeyboardMidiState();
    const octaveLabel = octave > 0 ? `+${octave}` : String(octave);
    return (
        <button
            className={`transport-keyboard-midi${active ? ' active' : ''}`}
            aria-pressed={active}
            aria-label="Computer keyboard MIDI"
            onClick={toggle}
            title={
                active
                    ? 'Playing the Computer Keyboard MIDI device: Z–/ and Q–] play notes, ← → shift the octave, Space sustains, Esc stops'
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
