/**
 * The notes of a note-mode tab's pads and steps. Pads are laid out as a
 * Push lays them: each pad to the right is the next note, each row up a
 * fourth. In key the notes are the scale's, chromatic every semitone.
 */
import type { GridTab } from './model';
import { midiOf, noteName } from './pitch';
import { degreeMidi, degreeOf, midiOfDegree, rowDegrees } from './scales';

/** Where the pads start: in key a degree, chromatic a MIDI note. */
export interface PadOrigin {
    /** Chromatic: the MIDI note of the bottom-left pad. */
    low: number;
    /** In key: the degree of the bottom-left pad. */
    lowDegree: number;
}

/** Chromatic: the semitones a row of pads climbs. */
const ROW_SEMITONES = 5;

/** The MIDI note of the pad at `col`, `row` (0 at the bottom), or null past
 *  the MIDI range. */
export function padMidi(
    tab: GridTab,
    origin: PadOrigin,
    col: number,
    row: number,
): number | null {
    const midi = tab.inKey
        ? degreeMidi(
              tab.key,
              origin.lowDegree + col + row * rowDegrees(tab.key),
          )
        : origin.low + col + row * ROW_SEMITONES;
    return midi >= 0 && midi <= 127 ? midi : null;
}

/** The MIDI note a step's note plays, or null for one the grid can't
 *  place. */
export function noteMidi(tab: GridTab, note: string): number | null {
    return tab.inKey ? midiOfDegree(tab.key, note) : midiOf(note);
}

/** MIDI note `midi` as the tab's steps write it. */
export function noteText(tab: GridTab, midi: number): string {
    return tab.inKey ? degreeOf(tab.key, midi) : noteName(midi, tab.flats);
}

/** The pads `by` octaves on, or `by` notes on when `fine`; null when that
 *  takes a pad past the MIDI range. */
export function movedPads(
    tab: GridTab,
    origin: PadOrigin,
    by: number,
    fine: boolean,
): PadOrigin | null {
    const step = fine ? 1 : tab.inKey ? tab.key.intervals.length : 12;
    const moved = tab.inKey
        ? { ...origin, lowDegree: origin.lowDegree + by * step }
        : { ...origin, low: origin.low + by * step };
    const corners = [padMidi(tab, moved, 0, 0), padMidi(tab, moved, 7, 3)];
    return corners.every((midi) => midi !== null) ? moved : null;
}
