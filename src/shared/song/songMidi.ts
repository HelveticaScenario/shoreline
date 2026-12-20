import { z } from 'zod';
import { noteNameMidi } from '../dsl/noteNames';

/**
 * The most bindings a song listens to at once, as the native tap allows; the
 * conductor and renderer cannot load the engine, so this mirrors it.
 */
export const SONG_MIDI_MAX_BINDINGS = 128;

const midiNumber = z.number().int().min(0).max(127);
const midiChannel = z.number().int().min(1).max(16);

/** A note or controller a song script listens to. */
export const songMidiBindingSchema = z.object({
    kind: z.enum(['note', 'cc']),
    number: midiNumber,
    /** 1–16; left out, every channel. */
    channel: midiChannel.optional(),
    /**
     * Matches any input whose name contains it, ignoring case; left out,
     * every input and the computer keyboard.
     */
    device: z.string().min(1).optional(),
});

export type SongMidiBinding = z.infer<typeof songMidiBindingSchema>;

export const songMidiBindingsSchema = z
    .array(songMidiBindingSchema)
    .max(SONG_MIDI_MAX_BINDINGS);

/** A MIDI event a song binding listens to, stamped with the engine's bar. */
export const songMidiEventSchema = z.object({
    kind: z.enum(['press', 'release', 'change']),
    number: midiNumber,
    channel: midiChannel,
    /** The velocity of a press or release, or the controller's value. */
    value: midiNumber,
    /** The input it came from, as the system names it. */
    device: z.string().max(256),
    /**
     * The session bar under a session clock, else completed bars plus
     * phase; left out when no engine runs, so the song stamps it on arrival.
     */
    bar: z.number().optional(),
});

export type SongMidiEvent = z.infer<typeof songMidiEventSchema>;

/**
 * Whether `binding` listens to `event`, exactly as the native tap decides:
 * the kind, number and channel agree, and the device's name contains the
 * binding's device, ignoring case.
 */
export function bindingMatches(
    binding: SongMidiBinding,
    event: Pick<SongMidiEvent, 'kind' | 'number' | 'channel' | 'device'>,
): boolean {
    const kind = event.kind === 'change' ? 'cc' : 'note';
    return (
        binding.kind === kind &&
        binding.number === event.number &&
        (binding.channel === undefined || binding.channel === event.channel) &&
        (binding.device === undefined ||
            event.device.toLowerCase().includes(binding.device.toLowerCase()))
    );
}

/**
 * The MIDI note number of `note`: a number 0–127 as it is, or a name like
 * `'c2'`, `'f#3'` or `'eb4'`, with `'c4'` = 60 and octave 4 when the name
 * gives none, as the patch reads `$saw('c')` and mini-notation's `c`.
 * Throws for anything else.
 */
export function midiNoteNumber(note: number | string): number {
    if (typeof note === 'number') {
        if (!Number.isInteger(note) || note < 0 || note > 127) {
            throw new RangeError(`MIDI note ${note} is outside 0–127`);
        }
        return note;
    }
    const number = noteNameMidi(note.trim(), 4);
    if (number === null) {
        throw new RangeError(`'${note}' is not a note name like 'c4' or 'f#3'`);
    }
    if (number < 0 || number > 127) {
        throw new RangeError(`Note '${note}' is outside MIDI's 0–127`);
    }
    return number;
}
