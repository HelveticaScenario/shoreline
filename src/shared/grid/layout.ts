/**
 * Where each part of the grid's views sits on a grid of a given size. Every
 * size keeps controls and tabs at the bottom: on a 16-wide grid one row of
 * controls, on an 8-wide one two layers of controls behind ⇧.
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
    | 'undo';

export interface GridLayout {
    cols: number;
    rows: number;
    /** Note mode: the rows of steps, `cols` steps to a row. */
    noteStepRows: number;
    /** Note mode: the keyboard's rows, one octave each, below the steps. */
    keyRows: number;
    /** Kit mode: the lanes shown at once, one to a row. */
    kitLanes: number;
    /** Roll and Params: the rows of pitches or of a bar. */
    barRows: number;
    /** The row of controls. */
    controlRow: number;
    /** The row of tabs. */
    tabRow: number;
    /** The control at each column of the control row; a second list is the
     *  layer behind ⇧. */
    controls: (GridControl | null)[][];
}

const WIDE: (GridControl | null)[] = [
    'edit',
    'roll',
    'params',
    null,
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

/** The layout for a grid of `cols` × `rows`: 8×8, 16×8 or 16×16, and the
 *  nearest of those for any other size. */
export function gridLayout(cols: number, rows: number): GridLayout {
    if (cols < 16) {
        return {
            barRows: 6,
            cols: 8,
            controlRow: 6,
            controls: [
                [
                    'edit',
                    'roll',
                    'params',
                    'pagePrev',
                    'pageNext',
                    'down',
                    'up',
                    'shift',
                ],
                [
                    'lens1',
                    'lens2',
                    'lens3',
                    'lens4',
                    'undo',
                    null,
                    null,
                    'shift',
                ],
            ],
            keyRows: 2,
            kitLanes: 6,
            noteStepRows: 4,
            rows: 8,
            tabRow: 7,
        };
    }
    if (rows >= 16) {
        return {
            barRows: 14,
            cols: 16,
            controlRow: 14,
            controls: [WIDE],
            keyRows: 6,
            kitLanes: 8,
            noteStepRows: 8,
            rows: 16,
            tabRow: 15,
        };
    }
    return {
        barRows: 6,
        cols: 16,
        controlRow: 6,
        controls: [WIDE],
        keyRows: 2,
        kitLanes: 6,
        noteStepRows: 4,
        rows: 8,
        tabRow: 7,
    };
}

/** The steps a page shows: note mode one lane's, kit mode each lane's. */
export function stepsPerPage(layout: GridLayout, kit: boolean): number {
    return kit ? layout.cols : layout.cols * layout.noteStepRows;
}
