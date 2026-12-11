import { describe, expect, test } from 'vitest';

import { defaultUi } from '../input';
import { gridLayout } from '../layout';
import type { GridStep, GridTab } from '../model';
import {
    frameLevels,
    levelOf,
    monoOf,
    renderFrame,
    type GridCell,
    type GridFrameInput,
    type GridUiState,
} from '../render';

const played = (note: string, velocity = 5): GridStep => ({
    chance: 1,
    kind: 'played',
    notes: [note],
    ratchet: 1,
    velocity,
});
const rest: GridStep = { kind: 'rest' };

const noteTab: GridTab = {
    flats: false,
    ghosts: [],
    id: '$grid-1',
    lanes: 1,
    mode: 'note',
    stepsPerCycle: 8,
    voices: [
        [
            played('c3', 3),
            rest,
            { kind: 'tie' },
            played('e3'),
            rest,
            rest,
            rest,
            rest,
        ],
    ],
};

const kitTab: GridTab = {
    flats: false,
    ghosts: [],
    id: '$grid-2',
    lanes: 1,
    mode: 'kit',
    stepsPerCycle: 4,
    voices: [[played('bd'), rest, rest, rest], null, [rest, played('ch')]],
};

function frame(
    {
        ui = {},
        ...input
    }: Partial<Omit<GridFrameInput, 'ui'>> & { ui?: Partial<GridUiState> } = {},
    cols = 16,
    rows = 8,
) {
    const cells = renderFrame({
        cols,
        flashing: { lanes: new Set(), tabs: new Set() },
        playing: [],
        rows,
        selected: 0,
        tabs: [noteTab, kitTab],
        ui: { ...defaultUi(), ...ui },
        ...input,
    });
    return {
        at: (x: number, y: number): GridCell => cells[y * cols + x],
        cells,
    };
}

describe('renderFrame', () => {
    test('has a cell per key', () => {
        expect(frame().cells).toHaveLength(128);
        expect(frame({}, 8, 8).cells).toHaveLength(64);
        expect(frame({}, 16, 16).cells).toHaveLength(256);
    });

    test('a played step lights at its velocity, a tie as a tail', () => {
        const { at } = frame();
        expect(at(0, 0)).toEqual({ kind: 'onset', velocity: 3 });
        expect(at(1, 0).kind).toBe('empty');
        expect(at(2, 0).kind).toBe('tail');
        expect(at(3, 0)).toEqual({ kind: 'onset', velocity: 5 });
        expect(at(8, 0).kind).toBe('off');
    });

    test('a step past the length that lengthening brings back lights dimly', () => {
        const ghosted = { ...noteTab, ghosts: [[rest, played('g3')]] };
        const { at } = frame({ tabs: [ghosted, kitTab] });
        expect(at(8, 0).kind).toBe('off');
        expect(at(9, 0).kind).toBe('ghost');
        expect(at(10, 0).kind).toBe('off');
        expect(levelOf(at(9, 0))).toBeLessThan(levelOf(at(3, 0)));
        expect(levelOf(at(9, 0))).toBeGreaterThan(levelOf(at(1, 0)));
        const roll = frame({
            tabs: [ghosted, kitTab],
            ui: { rollLow: 50, view: 'roll' },
        });
        const { barRows } = gridLayout(16, 8);
        expect(roll.at(9, barRows - 1 - (55 - 50)).kind).toBe('ghost');
        expect(roll.at(9, barRows - 1).kind).toBe('off');
    });

    test('roll’s empty steps light its rows as a keyboard on its side', () => {
        const { at } = frame({
            playing: [[{ loop: 0, step: 2 }]],
            ui: { rollLow: 48, view: 'roll' },
        });
        const { barRows } = gridLayout(16, 8);
        const row = (midi: number) => barRows - 1 - (midi - 48);
        expect(at(1, row(48)).kind).toBe('cRow');
        expect(at(1, row(49)).kind).toBe('off');
        expect(at(1, row(50)).kind).toBe('whiteRow');
        expect(at(2, row(49)).kind).toBe('playhead');
        expect(at(10, row(48)).kind).toBe('off');
        expect(levelOf({ kind: 'whiteRow' })).toBeLessThan(
            levelOf({ kind: 'cRow' }),
        );
        expect(levelOf({ kind: 'cRow' })).toBeLessThan(
            levelOf({ kind: 'playhead' }),
        );
    });

    test('the playhead lights the step it plays', () => {
        const { at } = frame({ playing: [[{ loop: 0, step: 3 }]] });
        expect(at(3, 0).kind).toBe('cursor');
        expect(at(0, 0).kind).toBe('onset');
    });

    test('a held step lights, and so do the keys it plays', () => {
        const { at } = frame({ ui: { held: ['3'] } });
        const { keyRows, noteStepRows } = gridLayout(16, 8);
        expect(at(3, 0).kind).toBe('held');
        // White keys rise from C3 along the lowest row, black keys above.
        const bottom = noteStepRows + keyRows - 1;
        expect(at(2, bottom).kind).toBe('keyLit');
        expect(at(1, bottom).kind).toBe('key');
        expect(at(1, bottom - 1).kind).toBe('blackKey');
        expect(at(0, bottom - 1).kind).toBe('off');
        expect(at(7, bottom).kind).toBe('off');
        expect(at(8, bottom).kind).toBe('key');
    });

    test('a kit lane plays its steps, and flashes at its edge', () => {
        const { at } = frame({
            flashing: { lanes: new Set([0]), tabs: new Set() },
            playing: [[], [{ loop: 0, step: 1 }, null, null]],
            selected: 1,
        });
        expect(at(0, 0).kind).toBe('flash');
        expect(at(1, 0).kind).toBe('cursor');
        expect(at(4, 0).kind).toBe('off');
        expect(at(0, 1).kind).toBe('empty');
        expect(at(1, 2).kind).toBe('onset');
    });

    test('the tab row lights the selected tab, a playing tab and the rest', () => {
        const { tabRow } = gridLayout(16, 8);
        const three = [noteTab, kitTab, { ...kitTab, id: '$grid-3' }];
        const { at } = frame({
            flashing: { lanes: new Set(), tabs: new Set([2]) },
            selected: 1,
            tabs: three,
        });
        expect(at(0, tabRow).kind).toBe('tab');
        expect(at(1, tabRow).kind).toBe('tabSelected');
        expect(at(2, tabRow).kind).toBe('flash');
        expect(at(3, tabRow).kind).toBe('off');
    });

    test('the controls light the view and shift; Roll only in note mode', () => {
        const { controlRow, controls } = gridLayout(16, 8);
        const col = (c: string) => controls[0].indexOf(c as never);
        const note = frame({ ui: { view: 'params' } });
        expect(note.at(col('params'), controlRow).kind).toBe('controlOn');
        expect(note.at(col('edit'), controlRow).kind).toBe('control');
        expect(note.at(col('roll'), controlRow).kind).toBe('control');
        const kit = frame({ selected: 1 });
        expect(kit.at(col('roll'), controlRow).kind).toBe('off');
        expect(kit.at(col('edit'), controlRow).kind).toBe('controlOn');
    });

    test('a params bar rises to its value', () => {
        const { barRows } = gridLayout(16, 8);
        const { at } = frame({ ui: { view: 'params' } });
        // Velocity 3 is nearest the third bar.
        expect(at(0, barRows - 1).kind).toBe('bar');
        expect(at(0, barRows - 3).kind).toBe('barTop');
        expect(at(0, barRows - 4).kind).toBe('off');
        expect(at(3, 0).kind).toBe('barTop');
        expect(at(1, barRows - 1).kind).toBe('off');
    });
});

describe('levels', () => {
    test('a varibright grid lights an onset brighter the louder it plays', () => {
        expect(levelOf({ kind: 'onset', velocity: 0 })).toBe(6);
        expect(levelOf({ kind: 'onset', velocity: 5 })).toBe(11);
        expect(levelOf({ kind: 'off' })).toBe(0);
        // A grid's lowest levels barely show, so the steps a lane loops over
        // light at 2.
        expect(levelOf({ kind: 'empty' })).toBe(2);
        expect(levelOf({ kind: 'cursor' })).toBe(15);
        expect(levelOf({ kind: 'tabSelected' })).toBe(15);
        expect(levelOf({ kind: 'tab' })).toBeLessThan(
            levelOf({ kind: 'tabSelected' }),
        );
    });

    test('a mono grid lights only what stands out, and blinks a flash', () => {
        expect(monoOf({ kind: 'onset', velocity: 1 }, false)).toBe(true);
        expect(monoOf({ kind: 'tabSelected' }, false)).toBe(true);
        expect(monoOf({ kind: 'tab' }, true)).toBe(false);
        expect(monoOf({ kind: 'empty' }, true)).toBe(false);
        expect(monoOf({ kind: 'key' }, true)).toBe(false);
        expect(monoOf({ kind: 'flash' }, true)).toBe(true);
        expect(monoOf({ kind: 'flash' }, false)).toBe(false);
    });

    test('frameLevels gives a level per cell for either kind of grid', () => {
        const cells: GridCell[] = [
            { kind: 'off' },
            { kind: 'tab' },
            { kind: 'onset', velocity: 2 },
            { kind: 'flash' },
        ];
        expect([...frameLevels(cells, true, false)]).toEqual([0, 4, 8, 9]);
        expect([...frameLevels(cells, false, true)]).toEqual([0, 0, 15, 15]);
        expect([...frameLevels(cells, false, false)]).toEqual([0, 0, 15, 0]);
    });

    test('every level is within 0–15', () => {
        const levels = frameLevels(
            frame({ playing: [[{ loop: 0, step: 0 }]] }).cells,
            true,
            true,
        );
        expect(Math.max(...levels)).toBeLessThanOrEqual(15);
    });
});
