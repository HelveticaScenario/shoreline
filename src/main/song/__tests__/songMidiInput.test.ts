import { describe, expect, test, vi } from 'vitest';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import {
    STOPPED_SONG,
    type SongControl,
    type SongState,
} from '../../../shared/song/songTypes';
import { SongMidiInput } from '../songMidiInput';
import { sessionSongControls } from '../songSessionControls';

const EVENT: SongMidiEvent = {
    bar: 3.5,
    channel: 1,
    device: 'Pads',
    kind: 'press',
    number: 36,
    value: 90,
};

function input() {
    let listener: ((event: SongMidiEvent) => void) | null = null;
    const synth = {
        listenSongMidi: vi.fn((callback: (event: SongMidiEvent) => void) => {
            listener = callback;
        }),
        setSongMidiBindings: vi.fn(),
    };
    const midi = vi.fn();
    const songInput = new SongMidiInput({ midi, synth });
    return {
        emit: (event: SongMidiEvent) => listener?.(event),
        midi,
        songInput,
        synth,
    };
}

const listening = (midi: SongState['midi']): SongState => ({
    ...STOPPED_SONG,
    midi,
    status: 'playing',
});

describe('the song’s MIDI input', () => {
    test('registers one native listener and hands each event on', () => {
        const { emit, midi, synth } = input();
        expect(synth.listenSongMidi).toHaveBeenCalledTimes(1);
        emit(EVENT);
        expect(midi).toHaveBeenCalledWith(EVENT);
    });

    test('tells the engine the bindings each time they change, and only then', () => {
        const { songInput, synth } = input();
        const kick = [{ kind: 'note' as const, number: 36 }];
        songInput.follow(listening(kick));
        songInput.follow({ ...listening(kick), cue: null, owned: ['bass'] });
        songInput.follow(STOPPED_SONG);
        songInput.follow(STOPPED_SONG);
        songInput.follow(listening(kick));
        expect(synth.setSongMidiBindings.mock.calls).toEqual([
            [kick],
            [[]],
            [kick],
        ]);
    });
});

describe('the song’s MIDI input in a session', () => {
    /** A peer's input whose song is the host's, as `sessionSongControls` reaches it. */
    function peer(shared: SongState) {
        const sent: SongControl[] = [];
        const controls = sessionSongControls({
            filePath: (rel) => `/peer/${rel}`,
            relPath: () => null,
            session: {
                getSnapshot: () => ({ song: shared }),
                isConnected: () => true,
                songControl: async (control) => {
                    sent.push(control);
                    return { refusal: null };
                },
            },
        })()!;
        let listener: ((event: SongMidiEvent) => void) | null = null;
        const synth = {
            listenSongMidi: (callback: (event: SongMidiEvent) => void) => {
                listener = callback;
            },
            setSongMidiBindings: vi.fn(),
        };
        const songInput = new SongMidiInput({
            midi: (event) => controls.midi(event),
            synth,
        });
        songInput.follow(controls.state());
        return { emit: (e: SongMidiEvent) => listener?.(e), sent, synth };
    }

    test('listens to the bindings the host shares, its patch path made the peer’s', () => {
        const kick = [{ device: 'pads', kind: 'note' as const, number: 36 }];
        const { synth } = peer({
            ...listening(kick),
            patchPath: 'acid.sl',
        });
        expect(synth.setSongMidiBindings).toHaveBeenCalledWith(kick);
    });

    test('sends each event to the host’s song, on a guest and on the host alike', () => {
        const { emit, sent } = peer(listening([{ kind: 'note', number: 36 }]));
        emit(EVENT);
        emit({ ...EVENT, kind: 'release', value: 0 });
        expect(sent).toEqual([
            { action: 'midi', event: EVENT },
            { action: 'midi', event: { ...EVENT, kind: 'release', value: 0 } },
        ]);
    });
});
