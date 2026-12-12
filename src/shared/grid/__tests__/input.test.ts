import { describe, expect, test } from 'vitest';

import type { GridGesture } from '../gestures';
import { GridInput, TAP_MS, type GridInputHost } from '../input';
import { BUTTONS, kitPadKey, stepKey, type GridButton } from '../layout';
import type { GridTab } from '../model';
import { C_MINOR, kitTab, noteTab, played, rest } from './fixtures';

const NOTES = noteTab([played('c3'), rest, rest, played('e3,g3', 2), rest]);
const KIT = kitTab([
    [played('bd'), rest, rest, rest],
    [rest, played('sd')],
]);

/** A grid over a host that records what it asks for. */
function harness(tabs: GridTab[] = [NOTES, KIT]) {
    const gestures: GridGesture[] = [];
    let selected = 0;
    const host: GridInputHost = {
        gesture: (g) => gestures.push(g),
        playingLoop: () => null,
        select: (index) => {
            selected = index;
        },
        selected: () => selected,
        tabs: () => tabs,
    };
    let now = 0;
    const input = new GridInput(host, () => now);
    const press = (x: number, y: number) => input.key(x, y, true);
    const release = (x: number, y: number) => input.key(x, y, false);
    const tap = (x: number, y: number) => {
        press(x, y);
        release(x, y);
    };
    const button = (name: GridButton, down: boolean) =>
        input.key(...BUTTONS[name], down);
    /** The note pad at column `col`, row `row` from the bottom. */
    const pad = (col: number, row: number): [number, number] => [col, 7 - row];
    return {
        button,
        gestures,
        input,
        pad,
        press,
        release,
        selected: () => selected,
        step: (i: number) => stepKey(i),
        tap,
        tapButton: (name: GridButton) => {
            button(name, true);
            button(name, false);
        },
        wait: (ms: number) => {
            now += ms;
        },
    };
}

describe('note mode', () => {
    test('a pad picks the note new steps take, and plays nothing', () => {
        const grid = harness();
        grid.tap(...grid.pad(4, 0));
        expect(grid.gestures).toEqual([]);
        expect(grid.input.ui().notes).toEqual([52]);
    });

    test('pads pressed together pick a chord, up to the lanes', () => {
        const grid = harness();
        grid.press(...grid.pad(0, 0));
        grid.press(...grid.pad(4, 0));
        grid.press(...grid.pad(2, 1));
        expect(grid.input.ui().notes).toEqual([52, 55]);
        grid.release(...grid.pad(0, 0));
        grid.release(...grid.pad(4, 0));
        grid.release(...grid.pad(2, 1));
        grid.tap(...grid.pad(0, 0));
        expect(grid.input.ui().notes).toEqual([48]);
    });

    test('a tapped step takes the chosen notes, lowest first', () => {
        const grid = harness();
        grid.press(...grid.pad(4, 0));
        grid.press(...grid.pad(0, 0));
        grid.release(...grid.pad(4, 0));
        grid.release(...grid.pad(0, 0));
        grid.tap(...grid.step(1));
        expect(grid.gestures).toEqual([
            { loop: 0, notes: ['c3', 'e3'], steps: [1], type: 'notes' },
        ]);
    });

    test('a tapped step that plays turns off, as does one with no notes chosen', () => {
        const grid = harness();
        grid.tap(...grid.step(0));
        grid.tap(...grid.step(2));
        expect(grid.gestures).toEqual([
            { loop: 0, step: 0, type: 'toggle' },
            { loop: 0, step: 2, type: 'toggle' },
        ]);
    });

    test('a step held past a tap changes nothing', () => {
        const grid = harness();
        grid.tap(...grid.pad(0, 0));
        grid.press(...grid.step(1));
        grid.wait(TAP_MS + 1);
        grid.release(...grid.step(1));
        expect(grid.gestures).toEqual([]);
    });

    test('a pad pressed while a step is held adds its note or takes it off', () => {
        const grid = harness();
        grid.press(...grid.step(3));
        grid.tap(...grid.pad(4, 0));
        grid.tap(...grid.pad(0, 0));
        grid.release(...grid.step(3));
        expect(grid.gestures).toEqual([
            { loop: 0, notes: ['g3'], steps: [3], type: 'notes' },
            // Two lanes: the newest notes stay.
            { loop: 0, notes: ['c3', 'g3'], steps: [3], type: 'notes' },
        ]);
    });

    test('a later step pressed while one is held ties it through', () => {
        const grid = harness();
        grid.press(...grid.step(0));
        grid.tap(...grid.step(2));
        grid.press(...grid.step(4));
        grid.release(...grid.step(0));
        expect(grid.gestures).toEqual([
            { from: 0, to: 2, type: 'tie' },
            { from: 0, to: 4, type: 'tie' },
        ]);
    });

    test('shift and a step set the length', () => {
        const grid = harness();
        grid.button('shift', true);
        grid.tap(...grid.step(11));
        expect(grid.gestures).toEqual([{ length: 12, type: 'length' }]);
    });

    test('the octave buttons move the pads, and shift by a note', () => {
        const grid = harness();
        grid.tapButton('octaveUp');
        expect(grid.input.ui().low).toBe(60);
        grid.button('shift', true);
        grid.tapButton('octaveDown');
        expect(grid.input.ui().low).toBe(59);
    });

    test('in key, pads are notes of the scale and steps take degrees', () => {
        const grid = harness([
            noteTab([rest, rest], { inKey: true, key: C_MINOR, lanes: 1 }),
        ]);
        expect(grid.input.ui().lowDegree).toBe(-7);
        grid.tap(...grid.pad(2, 1));
        expect(grid.input.ui().notes).toEqual([56]);
        grid.tap(...grid.step(0));
        expect(grid.gestures).toEqual([
            { loop: 0, notes: ['-2'], steps: [0], type: 'notes' },
        ]);
        grid.tapButton('octaveUp');
        expect(grid.input.ui().lowDegree).toBe(0);
    });
});

describe('kit mode', () => {
    const kit = () => harness([KIT]);

    test('a pad picks the lane, and a step press toggles its hit', () => {
        const grid = kit();
        grid.tap(...kitPadKey(1));
        expect(grid.input.ui().lane).toBe(1);
        grid.press(...grid.step(2));
        expect(grid.gestures).toEqual([
            { lane: 1, loop: 0, step: 2, type: 'toggle' },
        ]);
    });

    test('a pad held and a step set that lane’s length', () => {
        const grid = kit();
        grid.press(...kitPadKey(0));
        grid.tap(...grid.step(5));
        expect(grid.gestures).toEqual([{ lane: 0, length: 6, type: 'length' }]);
    });

    test('the keys right of the kit pads do nothing', () => {
        const grid = kit();
        grid.tap(5, 7);
        grid.press(...grid.step(0));
        expect(grid.input.ui().lane).toBe(0);
        expect(grid.gestures).toEqual([
            { lane: 0, loop: 0, step: 0, type: 'toggle' },
        ]);
    });
});

describe('the held screens', () => {
    test('holding tabs shows them, and a tap there selects one', () => {
        const grid = harness();
        grid.button('tabs', true);
        expect(grid.input.ui().screen).toBe('tabs');
        grid.tap(1, 0);
        grid.tap(5, 0);
        grid.button('tabs', false);
        expect(grid.selected()).toBe(1);
        expect(grid.input.ui().screen).toBeNull();
        expect(grid.gestures).toEqual([]);
    });

    test('holding scale picks the root, in key and the scale', () => {
        const grid = harness();
        grid.button('scale', true);
        grid.tap(2, 0);
        grid.tap(0, 1);
        grid.tap(1, 1);
        grid.tap(2, 2);
        grid.tap(0, 4);
        grid.button('scale', false);
        expect(grid.gestures).toEqual([
            { root: 2, type: 'key' },
            { inKey: true, type: 'key' },
            { inKey: false, type: 'key' },
            { scale: 'dorian', type: 'key' },
        ]);
    });

    test('a kit has no scale screen', () => {
        const grid = harness([KIT]);
        grid.button('scale', true);
        expect(grid.input.ui().screen).toBeNull();
    });

    test('a screen lets go of the steps held', () => {
        const grid = harness();
        grid.press(...grid.step(0));
        grid.button('tabs', true);
        expect(grid.input.ui().held).toEqual([]);
    });
});
