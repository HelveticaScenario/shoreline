import type { Synthesizer } from '@modular/core';
import type { SongMidiEvent } from '../../shared/song/songMidi';
import type { SongState } from '../../shared/song/songTypes';

export interface SongMidiInputDeps {
    synth: Pick<Synthesizer, 'listenSongMidi' | 'setSongMidiBindings'>;
    /** Takes each event the song listens to: the song the app plays or follows. */
    midi: (event: SongMidiEvent) => void;
}

/**
 * The app's MIDI inputs as the song hears them: the engine's MIDI thread
 * keeps only the events of the song's bindings, stamps each with the
 * engine's bar and calls back on the main thread, so nothing polls.
 */
export class SongMidiInput {
    private applied: string | null = null;

    constructor(private readonly deps: SongMidiInputDeps) {
        deps.synth.listenSongMidi((event) => deps.midi(event));
    }

    /** Listens to the bindings `state` lists, the song's or the host's in a session. */
    follow(state: SongState): void {
        const json = JSON.stringify(state.midi);
        if (json !== this.applied) {
            this.applied = json;
            this.deps.synth.setSongMidiBindings(state.midi);
        }
    }
}
