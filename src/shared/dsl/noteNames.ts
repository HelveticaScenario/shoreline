const SEMITONES: Readonly<Record<string, number>> = {
    a: 9,
    b: 11,
    c: 0,
    d: 2,
    e: 4,
    f: 5,
    g: 7,
};

/**
 * The MIDI note number of note name `name`, such as `'c4'` (60), `'F#3'` or
 * `'eb2'`, in `octave` when the name gives none; null when `name` is no
 * note name. The number may fall outside MIDI's 0–127.
 */
export function noteNameMidi(name: string, octave: number): number | null {
    const match = /^([a-g])([#b]?)(-?\d+)?$/.exec(name.toLowerCase());
    if (!match) {
        return null;
    }
    const [, letter, accidental, written] = match;
    const semitone =
        SEMITONES[letter] +
        (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0);
    return (Number(written ?? octave) + 1) * 12 + semitone;
}
