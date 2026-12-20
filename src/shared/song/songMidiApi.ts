/**
 * The song script's `midi` namespace: the notes and controllers a song
 * listens to, declared in `song.d.ts` inside `declare namespace midi` and
 * documented on the Docs panel's Song scripts page.
 */
import type { FunctionDoc } from '../dsl/referenceDocs';
import { songDocs, type SongTypeDoc } from './songDocShape';

/** The namespace a script calls the `SONG_MIDI_API` functions through. */
export const MIDI_NAMESPACE = 'midi';

/** The functions of `midi`, each declared as `name(...)` without the namespace. */
export const SONG_MIDI_API: FunctionDoc[] = [
    {
        declarations: ['note(note: NoteRef, options?: MidiOptions): MidiNote'],
        docs: songDocs(
            'Listen to a note',
            'A note of your MIDI controllers: `.onPress(fn)` calls `fn(velocity)` when it is pressed and `.onRelease(fn)` when it is let go, and `loopUntil(midi.note(36), ...)` repeats a part until it is pressed. A handler launches scenes with `queue()`, counting from the moment of the press, and its mistakes show in the song pane while the song plays on.',
            [
                {
                    code: `midi.note('c2').onPress(() => queue('drop', { on: 'nextBar' }));
midi.note('d2').onPress(() => queue('break', { bars: 2, on: 'nextBeat' }));

export async function arrange() {
    await cue('intro', { bars: 8 });
}`,
                    title: 'Pads launch scenes',
                },
            ],
        ),
        params: {
            note: "A note number, 0–127, or a name: `'c4'` is 60",
            options: 'The channel and input to listen to',
        },
        returns: { description: 'The note, to add handlers to or loop until' },
    },
    {
        declarations: [
            'cc(controller: number, options?: MidiOptions): MidiControl',
        ],
        docs: songDocs(
            'Listen to a knob or fader',
            'A knob, fader or pedal of your MIDI controllers, by its CC number: `.onChange(fn)` calls `fn(value)` with each new value, 0–127.',
            [
                {
                    code: `midi.cc(64).onChange((value) => {
    if (value >= 64) {
        queue('break', { on: 'nextBeat' });
    }
});

export async function arrange() {
    await cue('groove', { bars: 16 });
}`,
                    title: 'The sustain pedal drops a break',
                },
            ],
        ),
        params: {
            controller: 'The CC number, 0–127',
            options: 'The channel and input to listen to',
        },
        returns: { description: 'The controller, to add a handler to' },
    },
];

/** The types `midi` names, each declared in `song.d.ts`. */
export const SONG_MIDI_TYPES: SongTypeDoc[] = [
    {
        declaration: 'type NoteRef = number | string;',
        description:
            "A MIDI note: a number, 0–127, or a name such as `'c4'` (60), `'f#3'` or `'eb2'`. A name without an octave is in octave 4, as in `$saw('c')`.",
        name: 'NoteRef',
    },
    {
        declaration:
            'interface MidiOptions {\n    channel?: number;\n    device?: string;\n}',
        description:
            "`channel`: 1–16; without it, every channel. `device`: part of an input's name, ignoring case, `'launchpad'`, which opens that input; without it, every input and the computer keyboard.",
        name: 'MidiOptions',
    },
    {
        declaration:
            'interface MidiNote {\n    onPress(handler: (velocity: number) => void | Promise<void>): MidiNote;\n    onRelease(handler: () => void | Promise<void>): MidiNote;\n}',
        description:
            'A note `midi.note()` listens to. `onPress` calls its handler with the velocity, 1–127, and `onRelease` once the note is let go; both return the note, so they chain.',
        name: 'MidiNote',
    },
    {
        declaration:
            'interface MidiControl {\n    onChange(handler: (value: number) => void | Promise<void>): MidiControl;\n}',
        description:
            'A controller `midi.cc()` listens to: `onChange` calls its handler with each new value, 0–127, and returns the controller.',
        name: 'MidiControl',
    },
];
