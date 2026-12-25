import { useEffect } from 'react';
import electronAPI from '../electronAPI';
import { registerCommand, unregisterCommand } from '../keybindings/commands';
import { contextKeys } from '../keybindings/contextKey';
import { createKeyboardMidi } from './keyboardMidi';

export const TOGGLE_KEYBOARD_MIDI_COMMAND = 'shoreline.toggleKeyboardMidi';

export const keyboardMidi = createKeyboardMidi((note, velocity) =>
    electronAPI.midi.keyboardNote(note, velocity),
);

/** Installs keyboard MIDI mode on the window, with its toggle command. */
export function useKeyboardMidi(): void {
    useEffect(() => {
        const uninstall = keyboardMidi.install();
        const syncContextKey = () =>
            contextKeys.set(
                'keyboardMidiActive',
                keyboardMidi.getState().active,
            );
        syncContextKey();
        const unsubscribe = keyboardMidi.subscribe(syncContextKey);
        registerCommand(TOGGLE_KEYBOARD_MIDI_COMMAND, keyboardMidi.toggle, {
            label: 'Toggle Computer Keyboard MIDI',
            category: 'MIDI',
        });
        return () => {
            unregisterCommand(TOGGLE_KEYBOARD_MIDI_COMMAND);
            uninstall();
            unsubscribe();
        };
    }, []);
}
