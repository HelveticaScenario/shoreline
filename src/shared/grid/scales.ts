/**
 * The key a note-mode `$grid` plays in: the scale its pads light, and, in key,
 * the scale its steps are degrees of, written as `.scale(...)` writes one
 * (`c(minor)`, `eb3(dorian)`).
 */
import { midiOf } from './pitch';

/** The scales the grid's scale screen offers, in its order. */
export const GRID_SCALES = [
    'major',
    'minor',
    'dorian',
    'phrygian',
    'lydian',
    'mixolydian',
    'locrian',
    'harmonic minor',
    'melodic minor',
    'pentatonic major',
    'pentatonic minor',
    'blues',
    'whole tone',
] as const;

/** Each pitch class's name as a key's root. */
const ROOTS = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];

export interface GridKey {
    /** The root's pitch class, 0 (C) to 11. */
    root: number;
    /** The root's octave as written, null for none (octave 4). */
    octave: number | null;
    /** The scale's name, as written. */
    scale: string;
    /** The scale's semitones above the root, ascending from 0. */
    intervals: number[];
}

export const DEFAULT_KEY: GridKey = {
    intervals: [0, 2, 4, 5, 7, 9, 11],
    octave: null,
    root: 0,
    scale: 'major',
};

/** `key` as a scale spec, as in `c(minor)`. */
export function keySpec({ octave, root, scale }: GridKey): string {
    return `${ROOTS[root]}${octave ?? ''}(${scale})`;
}

/** The root, octave and scale of a scale spec, or null for anything else. */
export function readKeySpec(spec: string): Omit<GridKey, 'intervals'> | null {
    const match = /^\s*([a-g][#sbf]?)(-?\d+)?\s*\((.+)\)\s*$/i.exec(spec);
    const root = match && midiOf(match[1]);
    if (!match || root === null) {
        return null;
    }
    return {
        octave: match[2] === undefined ? null : Number(match[2]),
        root: root % 12,
        scale: match[3].trim(),
    };
}

/** The MIDI note of degree 0. */
function rootMidi({ octave, root }: GridKey): number {
    return (octave ?? 4) * 12 + 12 + root;
}

/** The MIDI note degree `degree` of `key` plays, raised `semitones`. */
export function degreeMidi(
    key: GridKey,
    degree: number,
    semitones = 0,
): number {
    const { intervals } = key;
    const len = intervals.length;
    const octaves = Math.floor(degree / len);
    const index = degree - octaves * len;
    return rootMidi(key) + octaves * 12 + intervals[index] + semitones;
}

/** MIDI note `midi` as a degree of `key`: the degree at or below it, raised
 *  with `+` to reach a note outside the scale (`2+`). */
export function degreeOf(key: GridKey, midi: number): string {
    const len = key.intervals.length;
    let degree = Math.floor(((midi - rootMidi(key)) / 12) * len) - len;
    while (degreeMidi(key, degree + 1) <= midi) {
        degree++;
    }
    return String(degree) + '+'.repeat(midi - degreeMidi(key, degree));
}

/** The MIDI note a degree (`2`, `4+`, `-1-`) of `key` plays, or null for
 *  anything else. */
export function midiOfDegree(key: GridKey, token: string): number | null {
    const match = /^(-?\d+)([+-]*)$/.exec(token);
    if (!match) {
        return null;
    }
    const marks = match[2];
    const semitones = marks.split('+').length - marks.split('-').length;
    return degreeMidi(key, Number(match[1]), semitones);
}

/** Whether MIDI note `midi` is in `key`'s scale. */
export function inScale(key: GridKey, midi: number): boolean {
    const pc = (((midi - key.root) % 12) + 12) % 12;
    return key.intervals.includes(pc);
}

/** Whether MIDI note `midi` is `key`'s root. */
export function isRoot(key: GridKey, midi: number): boolean {
    return (((midi - key.root) % 12) + 12) % 12 === 0;
}

/** The degrees a row of pads climbs: a fourth's worth of the scale. */
export function rowDegrees(key: GridKey): number {
    return key.intervals.filter((semitones) => semitones < 5).length;
}
