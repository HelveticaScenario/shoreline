/**
 * Where each part of the grid's views sits on a 16×8 grid, the one size
 * Shoreline plays: the view above, a row of controls and a row of tabs below.
 */

/** A control, by what it does. */
export type GridControl =
    | 'edit'
    | 'roll'
    | 'params'
    | 'pagePrev'
    | 'pageNext'
    | 'down'
    | 'up'
    | 'lens1'
    | 'lens2'
    | 'lens3'
    | 'lens4'
    | 'shift'
    | 'undo'
    | 'copy';

interface GridLayout {
    cols: number;
    rows: number;
    /** Note mode: the rows of steps, `cols` steps to a row. */
    noteStepRows: number;
    /** Note mode: the keyboard's rows below the steps, laid out by `keyAt`. */
    keyRows: number;
    /** Kit mode: the lanes shown at once, one to a row. */
    kitLanes: number;
    /** Roll and Params: the rows of pitches or of a bar. */
    barRows: number;
    /** The row of controls. */
    controlRow: number;
    /** The row of tabs. */
    tabRow: number;
    /** The control at each column of the control row. */
    controls: readonly (GridControl | null)[];
}

const CONTROLS: (GridControl | null)[] = [
    'edit',
    'roll',
    'params',
    'copy',
    'pagePrev',
    'pageNext',
    'down',
    'up',
    'lens1',
    'lens2',
    'lens3',
    'lens4',
    'shift',
    'undo',
    null,
    null,
];

export const GRID_LAYOUT: GridLayout = {
    barRows: 6,
    cols: 16,
    controlRow: 6,
    controls: CONTROLS,
    keyRows: 2,
    kitLanes: 6,
    noteStepRows: 4,
    rows: 8,
    tabRow: 7,
};

/** The steps a page shows: note mode one lane's, kit mode each lane's. */
export function stepsPerPage(kit: boolean): number {
    const { cols, noteStepRows } = GRID_LAYOUT;
    return kit ? cols : cols * noteStepRows;
}

/** A keyboard octave's columns: seven white keys and a gap. */
const OCTAVE_COLS = 8;
/** The white keys' and, on the row above, black keys' semitones by column:
 *  each black key sits above the white key to its right. */
const WHITE_KEYS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_KEYS = [null, 1, 3, null, 6, 8, 10];

/**
 * The MIDI note of the key at column `x`, row `row` of the keyboard, or null
 * for a gap. The keyboard is laid out like a piano: octaves side by side,
 * white keys on row 1 and black keys on row 0; `low` is the C at the bottom
 * left.
 */
export function keyAt(low: number, x: number, row: number): number | null {
    if (x < 0 || x >= GRID_LAYOUT.cols) {
        return null;
    }
    const col = x % OCTAVE_COLS;
    const semitone =
        row === 1
            ? (WHITE_KEYS[col] ?? null)
            : row === 0
              ? (BLACK_KEYS[col] ?? null)
              : null;
    if (semitone === null) {
        return null;
    }
    const midi = low + Math.floor(x / OCTAVE_COLS) * 12 + semitone;
    return midi > 127 ? null : midi;
}
