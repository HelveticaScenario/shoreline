import { describe, expect, test } from 'vitest';

import type { GridGesture } from '../gestures';
import { GridInput, TAP_MS, type GridInputHost } from '../input';
import { gridLayout, type GridControl } from '../layout';
import type { GridStep, GridTab } from '../model';
import { PARAM_PAGE_ORDER, PARAM_PAGES } from '../params';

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
    lanes: 2,
    mode: 'note',
    stepsPerCycle: 8,
    voices: [[played('c3'), rest, rest, played('e3', 2), rest, rest, rest]],
};

const kitTab: GridTab = {
    flats: false,
    ghosts: [],
    id: '$grid-2',
    lanes: 1,
    mode: 'kit',
    stepsPerCycle: 4,
    voices: [
        [played('bd'), rest, rest, rest],
        [rest, played('sd')],
    ],
};

/** A grid of `cols` × `rows` over a host that records what it asks for. */
function harness(cols = 16, rows = 8, tabs = [noteTab, kitTab]) {
    const gestures: GridGesture[] = [];
    const selects: number[] = [];
    let undos = 0;
    let selected = 0;
    const host: GridInputHost = {
        gesture: (g) => gestures.push(g),
        playingLoop: () => null,
        select: (index) => {
            selects.push(index);
            selected = index;
        },
        selected: () => selected,
        tabs: () => tabs,
        undo: () => undos++,
    };
    let now = 0;
    const input = new GridInput(host, cols, rows, () => now);
    const layout = gridLayout(cols, rows);
    const press = (x: number, y: number) => input.key(x, y, true);
    const release = (x: number, y: number) => input.key(x, y, false);
    const tap = (x: number, y: number) => {
        press(x, y);
        release(x, y);
    };
    /** The column of `control` on the first layer it shows on. */
    const col = (control: GridControl) => {
        const layer = layout.controls.findIndex((l) => l.includes(control));
        return { layer, x: layout.controls[layer].indexOf(control) };
    };
    const pressControl = (control: GridControl) =>
        press(col(control).x, layout.controlRow);
    const releaseControl = (control: GridControl) =>
        release(col(control).x, layout.controlRow);
    const tapControl = (control: GridControl) => {
        pressControl(control);
        releaseControl(control);
    };
    return {
        col,
        gestures,
        /** Let `ms` pass. */
        wait: (ms: number) => {
            now += ms;
        },
        input,
        layout,
        press,
        pressControl,
        release,
        releaseControl,
        selects,
        tap,
        tapControl,
        undos: () => undos,
    };
}

describe('note mode', () => {
    test('a step toggles on release', () => {
        const { gestures, press, release } = harness();
        press(2, 1);
        expect(gestures).toEqual([]);
        release(2, 1);
        expect(gestures).toEqual([{ loop: 0, step: 18, type: 'toggle' }]);
    });

    test('holding a step and letting go leaves it as it was', () => {
        const { gestures, press, release, wait } = harness();
        press(2, 1);
        wait(TAP_MS + 1);
        release(2, 1);
        expect(gestures).toEqual([]);
    });

    test('a step toggles the loop the lens shows', () => {
        const { gestures, tap, tapControl } = harness();
        tapControl('lens3');
        tap(0, 0);
        expect(gestures).toEqual([{ loop: 2, step: 0, type: 'toggle' }]);
    });

    test('a key with no step held picks the note new steps take', () => {
        const { gestures, input, layout, tap } = harness();
        // The lowest row holds the white keys up from C3.
        tap(2, layout.noteStepRows + layout.keyRows - 1);
        expect(gestures).toEqual([{ note: 'e3', type: 'key' }]);
        expect(input.ui().note).toBe('e3');
    });

    test('a key pressed while a step is held adds its note to the step, and the step doesn’t toggle', () => {
        const { gestures, layout, press, release, tap } = harness();
        const bottom = layout.noteStepRows + layout.keyRows - 1;
        press(0, 0);
        tap(4, bottom);
        release(0, 0);
        expect(gestures).toEqual([
            { loop: 0, notes: ['c3', 'g3'], steps: [0], type: 'notes' },
        ]);
    });
    test('a key a held step already plays takes that note off it', () => {
        const { gestures, layout, press, tap } = harness();
        const bottom = layout.noteStepRows + layout.keyRows - 1;
        press(0, 0);
        tap(0, bottom);
        expect(gestures).toEqual([
            { loop: 0, notes: [], steps: [0], type: 'notes' },
        ]);
    });
    test('a key pressed while an empty step is held plays that note there', () => {
        const { gestures, layout, press, tap } = harness();
        const bottom = layout.noteStepRows + layout.keyRows - 1;
        press(1, 0);
        tap(4, bottom);
        expect(gestures).toEqual([
            { loop: 0, notes: ['g3'], steps: [1], type: 'notes' },
        ]);
    });
    test('a held step keeps only as many notes as the tab has lanes', () => {
        const chord: GridTab = {
            ...noteTab,
            voices: [
                [
                    {
                        chance: 1,
                        kind: 'played',
                        notes: ['c3', 'e3'],
                        ratchet: 1,
                        velocity: 5,
                    },
                ],
            ],
        };
        const { gestures, layout, press, tap } = harness(16, 8, [chord]);
        const bottom = layout.noteStepRows + layout.keyRows - 1;
        press(0, 0);
        tap(4, bottom);
        expect(gestures.at(-1)).toEqual({
            loop: 0,
            notes: ['e3', 'g3'],
            steps: [0],
            type: 'notes',
        });
    });

    test('the later step ties whichever step is let go first', () => {
        const { gestures, press, release } = harness();
        press(1, 0);
        press(5, 0);
        release(1, 0);
        release(5, 0);
        expect(gestures).toEqual([{ from: 1, to: 5, type: 'tie' }]);
    });

    test('keys pressed while two steps are held set the notes of both', () => {
        const { gestures, layout, press, release, tap } = harness();
        const bottom = layout.noteStepRows + layout.keyRows - 1;
        press(1, 0);
        press(5, 0);
        tap(2, bottom);
        release(5, 0);
        release(1, 0);
        expect(gestures).toEqual([
            { loop: 0, notes: ['e3'], steps: [1, 5], type: 'notes' },
        ]);
    });

    test('holding a step and tapping a later one ties them', () => {
        const { gestures, press, release, tap } = harness();
        press(0, 0);
        tap(3, 0);
        release(0, 0);
        press(4, 0);
        tap(2, 1);
        release(4, 0);
        expect(gestures).toEqual([
            { from: 0, to: 3, type: 'tie' },
            { from: 4, to: 18, type: 'tie' },
        ]);
    });

    test('holding edit and tapping a step sets the length', () => {
        const { gestures, input, pressControl, releaseControl, tap } =
            harness();
        input.ui().view = 'roll';
        pressControl('edit');
        tap(5, 1);
        releaseControl('edit');
        expect(gestures).toEqual([{ length: 22, type: 'length' }]);
        expect(input.ui().view).toBe('edit');
        tap(5, 1);
        expect(gestures.at(-1)).toEqual({ loop: 0, step: 21, type: 'toggle' });
    });

    test('shift and a step make it loop two steps', () => {
        const { gestures, pressControl, releaseControl, tap } = harness();
        pressControl('shift');
        tap(3, 0);
        releaseControl('shift');
        expect(gestures).toEqual([{ count: 2, step: 3, type: 'loops' }]);
    });

    test('roll plays a pitch on a step, or rests a step playing only that', () => {
        const { gestures, layout, tap, tapControl } = harness();
        tapControl('roll');
        const row = (midi: number) => layout.barRows - 1 - (midi - 48);
        tap(1, row(50));
        tap(0, row(48));
        expect(gestures).toEqual([
            { loop: 0, notes: ['d3'], steps: [1], type: 'notes' },
            { loop: 0, step: 0, type: 'toggle' },
        ]);
    });

    test('roll moves a screen of pitches at a time', () => {
        const { gestures, input, layout, tap, tapControl } = harness();
        tapControl('roll');
        tapControl('up');
        expect(input.ui().rollLow).toBe(48 + layout.barRows);
        expect(input.ui().low).toBe(48);
        tap(1, layout.barRows - 1);
        expect(gestures).toEqual([
            { loop: 0, notes: ['f#3'], steps: [1], type: 'notes' },
        ]);
    });

    test('a step held while the tab changes is let go', () => {
        const { gestures, press, release, tap, layout } = harness();
        press(3, 0);
        tap(1, layout.tabRow);
        release(3, 0);
        tap(0, layout.tabRow);
        tap(5, 0);
        expect(gestures).toEqual([{ loop: 0, step: 5, type: 'toggle' }]);
    });

    test('a control let go after ⇧ changes layers is let go', () => {
        const { gestures, layout, press, release, tap } = harness(8, 8);
        const at = (layer: number, control: GridControl) =>
            layout.controls[layer].indexOf(control);
        press(at(0, 'edit'), layout.controlRow);
        press(at(0, 'shift'), layout.controlRow);
        release(at(0, 'edit'), layout.controlRow);
        release(at(0, 'shift'), layout.controlRow);
        tap(5, 0);
        press(at(0, 'shift'), layout.controlRow);
        press(at(1, 'copy'), layout.controlRow);
        release(at(0, 'shift'), layout.controlRow);
        release(at(1, 'copy'), layout.controlRow);
        tap(6, 0);
        expect(gestures).toEqual([
            { loop: 0, step: 5, type: 'toggle' },
            { loop: 0, step: 6, type: 'toggle' },
        ]);
    });
});

describe('kit mode', () => {
    function kit() {
        const h = harness();
        h.tap(1, h.layout.tabRow);
        return h;
    }

    test('holding a step of a lane and letting go leaves it as it was', () => {
        const { gestures, press, release, wait } = kit();
        press(2, 1);
        wait(TAP_MS + 1);
        release(2, 1);
        expect(gestures).toEqual([]);
    });

    test('a step of a lane toggles on release', () => {
        const { gestures, tap } = kit();
        tap(2, 1);
        expect(gestures).toEqual([
            { lane: 1, loop: 0, step: 2, type: 'toggle' },
        ]);
    });

    test('holding edit and tapping a step sets that lane’s length', () => {
        const { gestures, pressControl, releaseControl, tap } = kit();
        pressControl('edit');
        tap(5, 1);
        releaseControl('edit');
        expect(gestures).toEqual([{ lane: 1, length: 6, type: 'length' }]);
    });

    test('shift and a step make it loop two steps', () => {
        const { gestures, pressControl, tap } = kit();
        pressControl('shift');
        tap(0, 0);
        expect(gestures).toEqual([
            { count: 2, lane: 0, step: 0, type: 'loops' },
        ]);
    });

    test('roll is no view of a kit', () => {
        const { input, tapControl } = kit();
        tapControl('roll');
        expect(input.ui().view).toBe('edit');
    });
});

describe('tabs', () => {
    test('a press on the tab row selects that tab', () => {
        const { input, layout, selects, tap } = harness();
        input.ui().page = 1;
        tap(1, layout.tabRow);
        tap(5, layout.tabRow);
        expect(selects).toEqual([1]);
        // Each tab keeps its own view state.
        expect(input.ui().page).toBe(0);
        tap(0, layout.tabRow);
        expect(input.ui().page).toBe(1);
    });

    test('shift reaches the tabs past the first row', () => {
        const tabs = Array.from({ length: 10 }, (_, k) => ({
            ...noteTab,
            id: `$grid-${k + 1}`,
        }));
        const { layout, pressControl, selects, tap } = harness(8, 8, tabs);
        pressControl('shift');
        tap(1, layout.tabRow);
        tap(3, layout.tabRow);
        expect(selects).toEqual([9]);
    });
});

describe('params', () => {
    test('holding P and tapping a column picks the page', () => {
        const { input, pressControl, releaseControl, tap } = harness();
        pressControl('params');
        tap(2, 0);
        releaseControl('params');
        expect(input.ui().view).toBe('params');
        expect(input.ui().paramPage).toBe(PARAM_PAGE_ORDER[2]);
    });

    test('tapping a bar sets a step’s setting, and sets new steps’ velocity', () => {
        const { gestures, layout, tap, tapControl } = harness();
        tapControl('params');
        tap(0, layout.barRows - 2);
        expect(gestures).toEqual([
            {
                lane: undefined,
                loop: 0,
                param: 'velocity',
                step: 0,
                type: 'param',
                value: PARAM_PAGES.velocity.values[1],
            },
            { type: 'velocity', velocity: PARAM_PAGES.velocity.values[1] },
        ]);
    });

    test('tapping a step’s own bar takes its setting off', () => {
        const { gestures, layout, tap, tapControl } = harness();
        tapControl('params');
        // Step 3 plays at velocity 2, the second bar.
        tap(3, layout.barRows - 2);
        expect(gestures[0]).toMatchObject({ step: 3, value: null });
        expect(gestures[1]).toEqual({ type: 'velocity', velocity: 5 });
    });

    test('a rest, or a bar past the page’s values, sets nothing', () => {
        const { gestures, input, layout, pressControl, releaseControl, tap } =
            harness();
        tap(1, 0);
        gestures.length = 0;
        pressControl('params');
        tap(1, 0);
        releaseControl('params');
        expect(input.ui().paramPage).toBe('ratchet');
        tap(1, layout.barRows - 1);
        tap(0, 0);
        expect(gestures).toEqual([]);
    });

    test('the loops page sets how many steps a step loops', () => {
        const { gestures, layout, pressControl, releaseControl, tap } =
            harness();
        pressControl('params');
        tap(PARAM_PAGE_ORDER.indexOf('loops'), 0);
        releaseControl('params');
        tap(0, layout.barRows - 3);
        tap(0, layout.barRows - 1);
        expect(gestures).toEqual([
            { count: 3, lane: undefined, step: 0, type: 'loops' },
            { count: 1, lane: undefined, step: 0, type: 'loops' },
        ]);
    });

    test('a kit edits the lane last pressed', () => {
        const h = harness();
        h.tap(1, h.layout.tabRow);
        h.press(1, 1);
        h.tapControl('params');
        h.release(1, 1);
        h.gestures.length = 0;
        h.tap(1, h.layout.barRows - 1);
        expect(h.gestures[0]).toEqual({
            lane: 1,
            loop: 0,
            param: 'velocity',
            step: 1,
            type: 'param',
            value: PARAM_PAGES.velocity.values[0],
        });
    });
});

describe('controls', () => {
    test('undo asks the host to undo', () => {
        const { tapControl, undos } = harness();
        tapControl('undo');
        expect(undos()).toBe(1);
    });

    test('undo on an 8-wide grid sits behind shift', () => {
        const { col, layout, pressControl, tap, undos } = harness(8, 8);
        const { layer, x } = col('undo');
        expect(layer).toBe(1);
        tap(x, layout.controlRow);
        expect(undos()).toBe(0);
        pressControl('shift');
        tap(x, layout.controlRow);
        expect(undos()).toBe(1);
    });

    test('pages move within the steps, and octaves within the keyboard', () => {
        const { input, tapControl } = harness(8, 8);
        tapControl('pagePrev');
        expect(input.ui().page).toBe(0);
        tapControl('pageNext');
        tapControl('pageNext');
        // Eight steps fit the first page of 32.
        expect(input.ui().page).toBe(0);
        tapControl('up');
        expect(input.ui().low).toBe(60);
        tapControl('down');
        tapControl('down');
        expect(input.ui().low).toBe(36);
    });

    test('a lens control picks a loop, and again follows the playing loop', () => {
        const { input, tapControl } = harness();
        tapControl('lens2');
        expect(input.ui().lens).toBe(1);
        tapControl('lens2');
        expect(input.ui().lens).toBeNull();
    });
});

describe('copy', () => {
    test('holding copy, the first step tapped is copied onto the steps after it', () => {
        const { gestures, input, pressControl, releaseControl, tap } =
            harness();
        pressControl('copy');
        tap(1, 0);
        expect(input.ui().held).toEqual(['1']);
        tap(5, 0);
        tap(6, 0);
        releaseControl('copy');
        expect(gestures).toEqual([
            { from: 1, to: 5, type: 'paste' },
            { from: 1, to: 6, type: 'paste' },
        ]);
        expect(input.ui().held).toEqual([]);
        expect(input.ui().copying).toBe(false);
    });

    test('a kit step is copied onto any lane', () => {
        const { gestures, layout, pressControl, tap } = harness();
        tap(1, layout.tabRow);
        pressControl('copy');
        tap(2, 0);
        tap(4, 1);
        expect(gestures).toEqual([
            { from: 2, fromLane: 0, lane: 1, to: 4, type: 'paste' },
        ]);
    });

    test('copy and a page key copy the page onto that page, and show it', () => {
        const { gestures, input, pressControl, tapControl } = harness();
        pressControl('copy');
        tapControl('pageNext');
        expect(gestures).toEqual([
            { count: 64, from: 0, to: 64, type: 'pastePage' },
        ]);
        expect(input.ui().page).toBe(1);
    });
});
