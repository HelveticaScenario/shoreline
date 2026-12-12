/**
 * The grid chapter's diagrams: each is a grid, a `$grid` or two, where they
 * play and the keys a player presses, drawn by the same `GridApp` as a monome
 * grid.
 */
import {
    BUTTONS,
    GRID_COLS,
    kitPadKey,
    stepKey,
    type GridButton,
} from '../../../shared/grid/layout';
import type { GridMode, GridStep, GridTab } from '../../../shared/grid/model';
import { DEFAULT_KEY, type GridKey } from '../../../shared/grid/scales';

type GridKeyAt = readonly [number, number];

export interface GridDiagramSpec {
    tabs: GridTab[];
    selected: number;
    /** Keys pressed and let go, in turn. */
    taps?: GridKeyAt[];
    /** Keys then pressed and held down, in turn. */
    holds?: GridKeyAt[];
    /** The playhead of each tab, in cycles. */
    positions: (number | null)[];
    /** A label beside each band of rows, from its first row. */
    bands: { row: number; label: string }[];
    caption: string;
}

/** The letter each button shows in a diagram. */
const BUTTON_LABELS: Record<GridButton, string> = {
    live: 'L',
    octaveDown: '−',
    octaveUp: '+',
    scale: 'S',
    shift: '⇧',
    speed: '×',
    struct: 'X',
    tabs: 'T',
};

/** The label of each key, by index, where it has one. */
export function buttonLabels(): Map<number, string> {
    return new Map(
        Object.entries(BUTTONS).map(([button, [x, y]]) => [
            y * GRID_COLS + x,
            BUTTON_LABELS[button as GridButton],
        ]),
    );
}

/** A step written as the patch writes it, for the steps diagrams show:
 *  notes, `-`, `_` and a velocity `'v`. */
function step(token: string): GridStep {
    if (token === '-') return { kind: 'rest' };
    if (token === '_') return { kind: 'tie' };
    const [notes, velocity] = token.split("'");
    return {
        kind: 'played',
        notes: notes.replace(/^\[|\]$/g, '').split(','),
        velocity: velocity === undefined ? 5 : Number(velocity),
    };
}

/** Steps separated by spaces. */
const steps = (text: string): GridStep[] => text.trim().split(/\s+/).map(step);

function tab(
    mode: GridMode,
    voices: (string | null)[],
    { inKey = false, key = DEFAULT_KEY } = {},
): GridTab {
    return {
        flats: true,
        ghosts: [],
        id: `${mode}${voices.length}`,
        inKey,
        key,
        lanes: 3,
        mode,
        stepsPerCycle: 16,
        voices: voices.map((v) => (v === null ? null : steps(v))),
    };
}

const C_MINOR: GridKey = {
    intervals: [0, 2, 3, 5, 7, 8, 10],
    octave: null,
    root: 0,
    scale: 'minor',
};

const MELODY = tab(
    'note',
    ["c3 - eb3 _ g3 - c3'2.75 bb2 [c3,eb3,g3] _ _ - f3 - eb3 -"],
    { key: C_MINOR },
);

const DEGREES = tab(
    'note',
    ["-7 - -5 _ -3 - -7'2.75 -8 [-7,-5,-3] _ _ - -4 - -5 -"],
    {
        inKey: true,
        key: C_MINOR,
    },
);

const DRUMS = tab('kit', [
    'bd - - - bd - - - bd - - - bd - bd -',
    "- - - - sd - - - - - - - sd - - sd'2",
    'ch ch ch ch ch ch ch ch ch ch ch ch ch ch ch ch',
    null,
    'cp - - - - - - - - - - - - - - - - - - - - - - -',
]);

const BASS = tab('note', ['c2 _ _ - c2 _ eb2 -']);

const STRUCTURED = {
    ...tab('note', ['c3 eb3 g3 bb3 c4 g3']),
    stepsPerCycle: 8,
    struct: {
        ghosts: [],
        steps: steps('x - x x - x x -'),
        stepsPerCycle: 8,
    },
};

/** The note pad at column `col`, row `row` from the bottom. */
const pad = (col: number, row: number): GridKeyAt => [col, 7 - row];

const PAD_BANDS = [
    { label: 'steps', row: 0 },
    { label: 'pads', row: 4 },
];

export const GRID_DIAGRAMS = {
    kit: {
        bands: PAD_BANDS,
        caption:
            'Kit mode, the snare selected: its steps on top, a pad for each of the 16 hits below, `bd` at the bottom left. The kick and hi-hat pads are lit, as they have hits; the playhead is the brightest step.',
        positions: [1.3, 1.3],
        selected: 1,
        tabs: [MELODY, DRUMS],
        taps: [kitPadKey(1)],
    },
    notes: {
        bands: PAD_BANDS,
        caption:
            'Note mode, chromatic: each pad to the right a semitone up, each row up a fourth. Notes of C minor are lit, C brighter; the chord the third step holds is picked out on the pads.',
        positions: [0.3],
        selected: 0,
        tabs: [MELODY, DRUMS],
        holds: [stepKey(8)],
    },
    inKey: {
        bands: PAD_BANDS,
        caption:
            'In key, every pad is a note of C minor: each pad to the right the next note of the scale, each row a fourth up. The steps are degrees, so a new key moves them all.',
        positions: [0.1],
        selected: 0,
        tabs: [DEGREES],
        holds: [pad(0, 0), pad(2, 0), pad(4, 0)],
    },
    scale: {
        bands: [
            { label: 'roots', row: 0 },
            { label: 'scales', row: 2 },
        ],
        caption:
            'Holding S: the twelve roots as a keyboard, the octave beside it, In key and Chromatic, and the scales. This `$grid` is in C minor, in key.',
        positions: [null],
        selected: 0,
        tabs: [DEGREES],
        holds: [BUTTONS.scale],
    },
    struct: {
        bands: [{ label: 'struct', row: 0 }],
        caption:
            'Holding X: the struct’s 8 steps, its `x`s bright, the playhead on the sixth.',
        positions: [0.66],
        selected: 0,
        tabs: [STRUCTURED],
        holds: [BUTTONS.struct],
    },
    tabs: {
        bands: [{ label: 'tabs', row: 0 }],
        caption:
            'Holding T: a key for each `$grid` in the patch, from the top left. The second of three is selected.',
        positions: [0.3, 0.1, 0.4],
        selected: 1,
        tabs: [MELODY, DRUMS, BASS],
        holds: [BUTTONS.tabs],
    },
} satisfies Record<string, GridDiagramSpec>;

export type GridDiagramName = keyof typeof GRID_DIAGRAMS;
