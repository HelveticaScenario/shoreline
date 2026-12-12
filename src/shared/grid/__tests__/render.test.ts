import { describe, expect, test } from 'vitest';

import { defaultUi } from '../input';
import { BUTTONS, GRID_COLS, kitPadKey, stepKey } from '../layout';
import type { GridTab } from '../model';
import {
    frameLevels,
    levelOf,
    renderFrame,
    type GridCell,
    type GridFrameInput,
    type GridUiState,
} from '../render';
import { C_MINOR, kitTab, noteTab, played, rest, tie } from './fixtures';

const NOTES = noteTab(
    [played('c3', 3), tie, rest, played('e3,g3'), rest, rest, rest, rest],
    { key: C_MINOR },
);
const KIT = kitTab([
    [played('bd'), rest, rest, rest],
    null,
    [rest, played('ch')],
]);

function frame({
    tabs = [NOTES, KIT],
    selected = 0,
    ui = {},
    ...input
}: Partial<Omit<GridFrameInput, 'ui'>> & { ui?: Partial<GridUiState> } = {}) {
    const cells = renderFrame({
        flashing: { lanes: new Set(), tabs: new Set() },
        playing: [],
        selected,
        tabs,
        ui: { ...defaultUi(tabs[selected]), ...ui },
        ...input,
    });
    return {
        at: (x: number, y: number): GridCell => cells[y * GRID_COLS + x],
        cells,
    };
}

const kind = (cell: GridCell) => cell.kind;

describe('the steps', () => {
    test('light by what they play, up to the sequence’s length', () => {
        const { at } = frame();
        const kinds = [0, 1, 2, 3, 7, 8].map((i) => kind(at(...stepKey(i))));
        expect(kinds).toEqual([
            'onset',
            'tail',
            'empty',
            'onset',
            'empty',
            'off',
        ]);
        expect(at(...stepKey(0)).velocity).toBe(3);
    });

    test('the playhead and a held step are brightest', () => {
        const { at } = frame({
            playing: [[{ loop: 0, step: 2 }]],
            ui: { held: [3] },
        });
        expect(kind(at(...stepKey(2)))).toBe('cursor');
        expect(kind(at(...stepKey(3)))).toBe('held');
    });
});

describe('note pads', () => {
    /** The kind of the pad at `col`, row `row` from the bottom. */
    const pad = (f: ReturnType<typeof frame>, col: number, row: number) =>
        kind(f.at(col, 7 - row));

    test('chromatic, light the key’s notes and its root brighter', () => {
        const f = frame();
        // The bottom row runs from C3 a semitone a pad.
        expect([0, 1, 2, 3, 4].map((col) => pad(f, col, 0))).toEqual([
            'padRoot',
            'pad',
            'padLit',
            'padLit',
            'pad',
        ]);
        // Each row up is a fourth: F3 above C3.
        expect(pad(f, 0, 1)).toBe('padLit');
    });

    test('light the notes chosen, or the held step’s', () => {
        expect(pad(frame({ ui: { notes: [49] } }), 1, 0)).toBe('padSelected');
        const held = frame({ ui: { held: [3], notes: [49] } });
        expect(pad(held, 1, 0)).toBe('pad');
        expect(pad(held, 4, 0)).toBe('padStep');
        expect(pad(held, 2, 1)).toBe('padStep');
    });

    test('light the notes sounding, through a tie', () => {
        const f = frame({ playing: [[{ loop: 0, step: 1 }]] });
        expect(pad(f, 0, 0)).toBe('padSounding');
        expect(pad(f, 3, 0)).toBe('padLit');
    });

    test('in key, every pad is a note of the scale', () => {
        const inKey: GridTab = {
            ...NOTES,
            inKey: true,
            voices: [[played('-5'), rest]],
        };
        const f = frame({ playing: [[{ loop: 0, step: 0 }]], tabs: [inKey] });
        const row = [0, 1, 2, 3, 4, 5, 6, 7].map((col) => pad(f, col, 0));
        expect(row).toEqual([
            'padRoot',
            'padLit',
            'padSounding',
            'padLit',
            'padLit',
            'padLit',
            'padLit',
            'padRoot',
        ]);
    });
});

describe('kit pads', () => {
    test('light the lane chosen, lanes with hits, and lanes sounding', () => {
        const pad = (f: ReturnType<typeof frame>, lane: number) =>
            kind(f.at(...kitPadKey(lane)));
        const f = frame({
            flashing: { lanes: new Set([2]), tabs: new Set() },
            selected: 1,
        });
        expect([0, 1, 2, 3].map((lane) => pad(f, lane))).toEqual([
            'padSelected',
            'pad',
            'padSounding',
            'pad',
        ]);
        expect(pad(frame({ selected: 1, ui: { lane: 1 } }), 0)).toBe('padLit');
    });

    test('the steps are the chosen lane’s', () => {
        const { at } = frame({ selected: 1, ui: { lane: 2 } });
        expect(kind(at(...stepKey(1)))).toBe('onset');
        expect(kind(at(...stepKey(0)))).toBe('empty');
    });
});

describe('the buttons and screens', () => {
    test('show the buttons a note-mode tab takes', () => {
        const { at } = frame({ ui: { shift: true } });
        expect(kind(at(...BUTTONS.tabs))).toBe('button');
        expect(kind(at(...BUTTONS.scale))).toBe('button');
        expect(kind(at(...BUTTONS.shift))).toBe('buttonOn');
        expect(kind(at(...BUTTONS.octaveUp))).toBe('button');
    });

    test('a kit has no scale or octave buttons', () => {
        const { at } = frame({ selected: 1 });
        expect(kind(at(...BUTTONS.scale))).toBe('off');
        expect(kind(at(...BUTTONS.octaveUp))).toBe('off');
    });

    test('an octave button lights only while the pads can move', () => {
        const { at } = frame({ ui: { low: 0 } });
        expect(kind(at(...BUTTONS.octaveDown))).toBe('off');
    });

    test('the tab screen shows a key per tab from the top left', () => {
        const { at } = frame({
            flashing: { lanes: new Set(), tabs: new Set([1]) },
            tabs: [NOTES, KIT, NOTES],
            ui: { screen: 'tabs' },
        });
        expect([0, 1, 2, 3].map((x) => kind(at(x, 0)))).toEqual([
            'tabSelected',
            'flash',
            'tab',
            'off',
        ]);
        expect(kind(at(...BUTTONS.tabs))).toBe('buttonOn');
    });

    test('the scale screen lights the key chosen', () => {
        const { at } = frame({ ui: { screen: 'scale' } });
        expect(kind(at(0, 0))).toBe('optionOn');
        expect(kind(at(1, 0))).toBe('option');
        expect(kind(at(0, 1))).toBe('option');
        expect(kind(at(1, 1))).toBe('optionOn');
        expect(kind(at(1, 2))).toBe('optionOn');
        expect(kind(at(0, 2))).toBe('option');
    });
});

describe('levelOf', () => {
    test('lights steps by velocity, between their neighbours', () => {
        expect(levelOf({ kind: 'onset', velocity: 0 })).toBe(6);
        expect(levelOf({ kind: 'onset', velocity: 5 })).toBe(11);
        expect(levelOf({ kind: 'cursor' })).toBe(15);
    });

    test('a frame is a level per key', () => {
        expect(frameLevels(frame().cells)).toHaveLength(128);
    });
});
