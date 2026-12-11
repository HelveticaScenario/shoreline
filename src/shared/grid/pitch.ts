/**
 * Note names as mini-notation writes them (`c3`, `eb`, `f#2`, `cs4`), as MIDI
 * note numbers the keyboard and Roll lay out. An octave left out is 4.
 */
import {
    isBlackKey as isBlackSemitone,
    pitchClass,
    tryParseSliderValue,
    voltsToNoteName,
} from '../dsl/sliderUnits';

/** The MIDI note `note` names, or null for anything else (`x`, `60`, `bd`).
 *  A chord symbol (`c3:M7`) gives its root. */
export function midiOf(note: string): number | null {
    const root = note
        .split(':')[0]
        .replace(/^([a-gA-G])s/, '$1#')
        .replace(/^([a-gA-G])f/, '$1b');
    const parsed = tryParseSliderValue(root);
    return parsed?.unit === 'note' ? Math.round(parsed.volts * 12) + 60 : null;
}

const FLATS = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

/** The name of MIDI note `midi`, spelled with flats when `flats`. */
export function noteName(midi: number, flats = false): string {
    return flats
        ? `${FLATS[pitchClass(midi)]}${Math.floor(midi / 12) - 1}`
        : voltsToNoteName((midi - 60) / 12);
}

/** Whether a steps string spells its accidentals with flats. */
export function spellsFlats(source: string): boolean {
    return /(?<![a-z])[a-g]b(?=-?\d|[\s,\]>'*?:]|$)/i.test(source);
}

/** Whether MIDI note `midi` is a black key. */
export function isBlackKey(midi: number): boolean {
    return isBlackSemitone(midi - 60);
}
