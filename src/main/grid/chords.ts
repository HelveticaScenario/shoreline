/**
 * Chord symbols as the grid reads and writes them, named by the engine as
 * the scope and the editor's piano roll name them: a step's `c3:M7` lights its four notes,
 * and notes held together that make a chord are written as that chord.
 */
import { nameNotes, noteVoltages } from '@modular/core';

import { midiOf, noteName } from '../../shared/grid/pitch';

/** The MIDI notes of `note`: each tone of a chord symbol, or the note. */
export function tonesOf(note: string): number[] {
    if (!note.includes(':')) {
        const midi = midiOf(note);
        return midi === null ? [] : [midi];
    }
    try {
        return noteVoltages(note).map((volts) => 60 + Math.round(volts * 12));
    } catch {
        return [];
    }
}

/** The chord symbol `notes` make, as in `c3:M7`, its root spelled with flats
 *  when `flats`; null when they make none. */
export function chordOf(notes: string[], flats: boolean): string | null {
    const name = nameNotes(notes.flatMap(tonesOf));
    const symbol = name && /^([a-g]#?-?\d+)(:.*)$/.exec(name);
    if (!symbol) {
        return null;
    }
    const root = midiOf(symbol[1]);
    return root === null ? null : noteName(root, flats) + symbol[2];
}
