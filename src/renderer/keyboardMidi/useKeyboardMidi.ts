import { useEffect, useSyncExternalStore } from 'react';
import electronAPI from '../electronAPI';
import { registerCommand, unregisterCommand } from '../keybindings/commands';
import { contextKeys } from '../keybindings/contextKey';
import { setKeyClaim } from '../keybindings/keymap';
import {
    createKeyboardMidi,
    type KeyboardMidi,
    type KeyboardMidiState,
} from './keyboardMidi';

export const TOGGLE_KEYBOARD_MIDI_COMMAND = 'shoreline.toggleKeyboardMidi';

let instance: KeyboardMidi | null = null;

function keyboardMidi(): KeyboardMidi {
    instance ??= createKeyboardMidi({
        send: (status, data1, data2) =>
            electronAPI.midi.keyboardSend(status, data1, data2),
        release: () => electronAPI.midi.keyboardRelease(),
    });
    return instance;
}

/** Installs keyboard MIDI mode on the window, with its toggle command. */
export function useKeyboardMidi(): void {
    useEffect(() => {
        const midi = keyboardMidi();
        const uninstall = midi.install(window);
        setKeyClaim(midi.claims);
        const syncContextKey = () =>
            contextKeys.set('keyboardMidiActive', midi.getState().active);
        syncContextKey();
        const unsubscribe = midi.subscribe(syncContextKey);
        registerCommand(TOGGLE_KEYBOARD_MIDI_COMMAND, () => midi.toggle(), {
            label: 'Toggle Computer Keyboard MIDI',
            category: 'MIDI',
        });
        return () => {
            unregisterCommand(TOGGLE_KEYBOARD_MIDI_COMMAND);
            unsubscribe();
            setKeyClaim(null);
            uninstall();
            contextKeys.set('keyboardMidiActive', false);
        };
    }, []);
}

/** Keyboard MIDI mode's state, with its toggle. */
export function useKeyboardMidiState(): KeyboardMidiState & {
    toggle: () => void;
} {
    const midi = keyboardMidi();
    const state = useSyncExternalStore(midi.subscribe, midi.getState);
    return { ...state, toggle: midi.toggle };
}
