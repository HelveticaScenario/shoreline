/**
 * The grid chapter's diagrams: each is a grid, a `$grid` or two and where
 * they play, drawn through the same views as a monome grid.
 */
import { defaultUi } from '../../../shared/grid/input';
import { gridLayout, type GridControl } from '../../../shared/grid/layout';
import type { GridMode, GridStep, GridTab } from '../../../shared/grid/model';
import type { GridUiState } from '../../../shared/grid/render';

export interface GridDiagramSpec {
    cols: number;
    rows: number;
    tabs: GridTab[];
    selected: number;
    ui: GridUiState;
    /** The playhead of each tab, in cycles. */
    positions: (number | null)[];
    /** A label beside each band of rows, from its first row. */
    bands: { row: number; label: string }[];
    caption: string;
}

/** The letter each control shows in a diagram. */
export const CONTROL_LABELS: Record<GridControl, string> = {
    down: '−',
    copy: 'C',
    edit: 'E',
    lens1: '1',
    lens2: '2',
    lens3: '3',
    lens4: '4',
    pageNext: '›',
    pagePrev: '‹',
    params: 'P',
    roll: 'R',
    shift: '⇧',
    undo: '↶',
    up: '+',
};

/**
 * A step written as the patch writes it, for the steps diagrams show: notes,
 * `-`, `_`, `<…>`, a velocity `'v`, a ratchet `*n` and a chance `?p`.
 */
function step(token: string): GridStep {
    if (token === '-') return { kind: 'rest' };
    if (token === '_') return { kind: 'tie' };
    if (token.startsWith('<')) {
        return { kind: 'loop', loops: token.slice(1, -1).split('|').map(step) };
    }
    const match = /^([^'*?]+)(?:'([\d.]+))?(?:\*(\d))?(?:\?([\d.]+))?$/.exec(
        token,
    );
    if (!match) return { kind: 'other' };
    const [, notes, velocity, ratchet, chance] = match;
    return {
        chance: chance === undefined ? 1 : Number(chance),
        kind: 'played',
        notes: notes.replace(/^\[|\]$/g, '').split(','),
        ratchet: ratchet === undefined ? 1 : Number(ratchet),
        velocity: velocity === undefined ? 5 : Number(velocity),
    };
}

/** Steps separated by spaces; a `<…>` step separates its loops with `|`. */
const steps = (text: string): GridStep[] => text.trim().split(/\s+/).map(step);

function tab(
    mode: GridMode,
    voices: (string | null)[],
    stepsPerCycle = 16,
): GridTab {
    return {
        flats: false,
        id: `${mode}${voices.length}`,
        lanes: 1,
        mode,
        stepsPerCycle,
        ghosts: [],
        voices: voices.map((v) => (v === null ? null : steps(v))),
    };
}

const ui = (changes: Partial<GridUiState> = {}): GridUiState => ({
    ...defaultUi(),
    ...changes,
});

const MELODY = tab('note', [
    "c3 - eb3 _ g3 - c3'2.75 bb2 c3 _ _ - <g3|f3> - eb3*2 -",
]);

const DRUMS = tab('kit', [
    'bd - - - bd - - - bd - - - bd - bd -',
    "- - - - sd - - - - - - - sd - - sd'2",
    'ch ch ch ch ch ch ch ch ch ch ch ch ch ch ch ch?0.5',
    null,
    'cp - - - - - - - - - - - - - - - - - - - - - - -',
]);

const BASS = tab('note', ['c2 _ _ - c2 _ eb2 -']);

/** Rows and their labels on a 16×8 grid. */
const NOTE_BANDS = [
    { label: 'steps', row: 0 },
    { label: 'keys', row: 4 },
    { label: 'controls', row: 6 },
    { label: 'tabs', row: 7 },
];

const KIT_BANDS = [
    { label: 'lanes', row: 0 },
    { label: 'controls', row: 6 },
    { label: 'tabs', row: 7 },
];

export const GRID_DIAGRAMS = {
    controls: {
        bands: [
            { label: 'controls', row: 6 },
            { label: 'tabs', row: 7 },
        ],
        caption:
            'The bottom two rows. Controls, left to right: E edit, R roll, P params, C copy, ‹ › pages, − + octave or lanes, 1–4 the loop lens, ⇧ shift, ↶ undo. Below them, a tab for each `$grid`: here the second of three is selected.',
        cols: 16,
        positions: [0.3, 0.1, 0.4],
        rows: 8,
        selected: 1,
        tabs: [MELODY, DRUMS, BASS],
        ui: ui({ low: 48 }),
    },
    kit: {
        bands: KIT_BANDS,
        caption:
            'Kit mode: a lane per drum, `bd` at the top, each with its own playhead. The clap lane is 24 steps long, so it loops against the others.',
        cols: 16,
        positions: [1.3, 1.3],
        rows: 8,
        selected: 1,
        tabs: [MELODY, DRUMS],
        ui: ui(),
    },
    large: {
        bands: [
            { label: 'steps', row: 0 },
            { label: 'keys', row: 8 },
            { label: 'controls', row: 14 },
            { label: 'tabs', row: 15 },
        ],
        caption:
            'A 16×16 grid: 128 steps on eight rows, and six octaves of keys, two to each pair of rows.',
        cols: 16,
        positions: [0.55],
        rows: 16,
        selected: 0,
        tabs: [MELODY],
        ui: ui({ low: 36 }),
    },
    lens: {
        bands: NOTE_BANDS,
        caption:
            'The loop lens on its second loop: the `<g3 f3>` step shows `f3`, and an edit there changes only what the second loop plays.',
        cols: 16,
        positions: [1.2],
        rows: 8,
        selected: 0,
        tabs: [MELODY],
        ui: ui({ lens: 1, low: 48 }),
    },
    notes: {
        bands: NOTE_BANDS,
        caption:
            'Note mode on a 16×8 grid. Steps light by velocity, ties dimmer; the held step and the playhead are brightest. The keys light the notes of the held step, `eb3`.',
        cols: 16,
        positions: [0.3],
        rows: 8,
        selected: 0,
        tabs: [MELODY, DRUMS],
        ui: ui({ held: ['2'], low: 48 }),
    },
    params: {
        bands: [
            { label: 'values', row: 0 },
            { label: 'controls', row: 6 },
            { label: 'tabs', row: 7 },
        ],
        caption:
            'Params on the velocity page: a bar per step, taller for louder. The seventh step is softer than the rest.',
        cols: 16,
        positions: [0.3],
        rows: 8,
        selected: 0,
        tabs: [MELODY, DRUMS],
        ui: ui({ low: 48, paramPage: 'velocity', view: 'params' }),
    },
    roll: {
        bands: [
            { label: 'pitches', row: 0 },
            { label: 'controls', row: 6 },
            { label: 'tabs', row: 7 },
        ],
        caption:
            'Roll: a row per pitch, highest at the top, with ties drawn as tails.',
        cols: 16,
        positions: [0.3],
        rows: 8,
        selected: 0,
        tabs: [MELODY, DRUMS],
        ui: ui({ rollLow: 48, view: 'roll' }),
    },
    small: {
        bands: [
            { label: 'steps', row: 0 },
            { label: 'keys', row: 4 },
            { label: 'controls', row: 6 },
            { label: 'tabs', row: 7 },
        ],
        caption:
            'An 8×8 grid: 32 steps on four rows, an octave of keys, and the controls on two layers, the second while ⇧ is held.',
        cols: 8,
        positions: [0.3],
        rows: 8,
        selected: 0,
        tabs: [MELODY, DRUMS],
        ui: ui({ low: 48 }),
    },
} satisfies Record<string, GridDiagramSpec>;

export type GridDiagramName = keyof typeof GRID_DIAGRAMS;

/** The label of each control of `spec`'s grid, by column, on the layer its
 *  ⇧ state shows. */
export function controlLabels(spec: GridDiagramSpec): (string | null)[] {
    const { controls } = gridLayout(spec.cols, spec.rows);
    const layer = controls[spec.ui.shift ? controls.length - 1 : 0];
    return layer.map((c) => (c === null ? null : CONTROL_LABELS[c]));
}
