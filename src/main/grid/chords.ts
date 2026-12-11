/**
 * Chord symbols as the grid reads and writes them: a step's `c3:M7` lights
 * its four notes, and notes held together that make a chord the notation
 * names are written as that chord.
 */
import { noteVoltages } from '@modular/core';

import { midiOf, noteName } from '../../shared/grid/pitch';

/** The chords the grid writes, simplest first: the first that fits wins. */
const SYMBOLS = [
    'M',
    'm',
    'dim',
    'aug',
    'sus4',
    'sus2',
    '7',
    'M7',
    'm7',
    'mM7',
    'dim7',
    'h7',
    '6',
    'm6',
    '7sus4',
    'add9',
    'madd9',
    '9',
    'M9',
    'm9',
    '69',
    '11',
    'm11',
    '13',
    'M13',
    'm13',
];

/** The fewest notes the grid writes as a chord. */
const FEWEST = 3;

interface Shape {
    /** The symbol after the root, inversion included. */
    symbol: string;
    /** Semitones of each note above the written root, ascending. */
    intervals: number[];
}

let shapes: Shape[] | null = null;

/** Every chord the grid writes, in root position and then each inversion. */
function chordShapes(): Shape[] {
    if (!shapes) {
        const all = SYMBOLS.map((symbol) => ({
            intervals: semitones(`c4:${symbol}`) ?? [],
            symbol,
        }));
        shapes = [
            ...all,
            ...all.flatMap(({ intervals, symbol }) =>
                intervals.slice(1).map((_, k) => ({
                    intervals: semitones(`c4:${symbol}^${k + 1}`) ?? [],
                    symbol: `${symbol}^${k + 1}`,
                })),
            ),
        ];
    }
    return shapes;
}

/** The semitones above C4 of each note of `literal`; null when it isn't a
 *  note or chord. */
function semitones(literal: string): number[] | null {
    try {
        return noteVoltages(literal).map((volts) => Math.round(volts * 12));
    } catch {
        return null;
    }
}

/** The MIDI notes of `note`: each tone of a chord symbol, or the note. */
export function tonesOf(note: string): number[] {
    if (!note.includes(':')) {
        const midi = midiOf(note);
        return midi === null ? [] : [midi];
    }
    return (semitones(note) ?? []).map((s) => 60 + s);
}

/** The chord symbol `notes` make, as in `c3:M7`, spelled with flats when
 *  `flats`; null when they make none the grid writes. */
export function chordOf(notes: string[], flats: boolean): string | null {
    const midis = [...new Set(notes.flatMap(tonesOf))].sort((a, b) => a - b);
    if (midis.length < FEWEST) {
        return null;
    }
    for (const { intervals, symbol } of chordShapes()) {
        if (intervals.length !== midis.length) continue;
        const root = midis[0] - intervals[0];
        if (intervals.every((s, i) => midis[i] - root === s)) {
            return `${noteName(root, flats)}:${symbol}`;
        }
    }
    return null;
}
