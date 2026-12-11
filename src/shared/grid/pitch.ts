/**
 * Note names as mini-notation writes them (`c3`, `eb`, `f#2`, `cs4`), as MIDI
 * note numbers the keyboard and Roll lay out. An octave left out is 4.
 */

const LETTERS: Record<string, number> = {
    a: 9,
    b: 11,
    c: 0,
    d: 2,
    e: 4,
    f: 5,
    g: 7,
};

const NOTE = /^([a-gA-G])(#|s|b|f)?(-?\d+)?(?::|$)/;

/** The MIDI note `note` names, or null for anything else (`x`, `60`, `bd`).
 *  A chord symbol (`c3:M7`) gives its root. */
export function midiOf(note: string): number | null {
    const match = NOTE.exec(note);
    if (!match) {
        return null;
    }
    const [, letter, accidental, octave] = match;
    const shift =
        accidental === '#' || accidental === 's'
            ? 1
            : accidental === 'b' || accidental === 'f'
              ? -1
              : 0;
    return (
        (Number(octave ?? 4) + 1) * 12 + LETTERS[letter.toLowerCase()] + shift
    );
}

const SHARPS = [
    'c',
    'c#',
    'd',
    'd#',
    'e',
    'f',
    'f#',
    'g',
    'g#',
    'a',
    'a#',
    'b',
];
const FLATS = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

/** The name of MIDI note `midi`, spelled with flats when `flats`. */
export function noteName(midi: number, flats = false): string {
    const names = flats ? FLATS : SHARPS;
    return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/** Whether a steps string spells its accidentals with flats. */
export function spellsFlats(source: string): boolean {
    return /(?<![a-z])[a-g]b(?=-?\d|[\s,\]>'*?:]|$)/i.test(source);
}

/** Whether MIDI note `midi` is a black key. */
export function isBlackKey(midi: number): boolean {
    return [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12);
}
