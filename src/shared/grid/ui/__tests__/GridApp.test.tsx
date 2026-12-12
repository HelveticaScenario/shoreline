import { describe, expect, test } from 'vitest';

import {
    BUTTONS,
    KEY_MODE_KEYS,
    kitPadKey,
    octaveKey,
    rootKey,
    SPEED_ROWS,
    SPEEDS,
    stepKey,
} from '../../layout';
import type { GridTab } from '../../model';
import {
    C_MINOR,
    kitTab,
    noteTab,
    played,
    rest,
    tie,
} from '../../__tests__/fixtures';
import { levelOf } from '../cells';
import { TAP_MS } from '../renderer';
import { gridHarness } from './harness';

const NOTES = noteTab([played('c3'), rest, rest, played('e3,g3', 2), rest]);
const KIT = kitTab([
    [played('bd'), rest, rest, rest],
    [rest, played('sd')],
    [rest, played('ch')],
]);

describe('note mode', () => {
    test('a pad picks the note new steps take, and plays nothing', () => {
        const grid = gridHarness([NOTES]);
        grid.tap(...grid.pad(4, 0));
        expect(grid.gestures).toEqual([]);
        expect(grid.at(...grid.pad(4, 0))).toBe('padSelected');
    });

    test('pads pressed together pick a chord, up to the lanes', () => {
        const grid = gridHarness([NOTES]);
        grid.press(...grid.pad(0, 0));
        grid.press(...grid.pad(4, 0));
        grid.press(...grid.pad(2, 1));
        expect(grid.at(...grid.pad(0, 0))).toBe('padRoot');
        expect(grid.at(...grid.pad(4, 0))).toBe('padSelected');
        expect(grid.at(...grid.pad(2, 1))).toBe('padSelected');
        grid.release(...grid.pad(0, 0));
        grid.release(...grid.pad(4, 0));
        grid.release(...grid.pad(2, 1));
        grid.tap(...grid.pad(0, 0));
        expect(grid.at(...grid.pad(0, 0))).toBe('padSelected');
        expect(grid.at(...grid.pad(4, 0))).toBe('padLit');
    });

    test('a tapped step takes the chosen notes, lowest first', () => {
        const grid = gridHarness([NOTES]);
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
        const grid = gridHarness([NOTES]);
        grid.tap(...grid.step(0));
        grid.tap(...grid.step(2));
        expect(grid.gestures).toEqual([
            { loop: 0, step: 0, type: 'toggle' },
            { loop: 0, step: 2, type: 'toggle' },
        ]);
    });

    test('a tap is a release within the tap time, whatever else is down', () => {
        const grid = gridHarness([NOTES]);
        grid.tap(...grid.pad(0, 0));
        grid.press(...grid.pad(4, 0));
        grid.tap(...grid.step(1));
        expect(grid.gestures).toEqual([
            { loop: 0, notes: ['e3'], steps: [1], type: 'notes' },
        ]);
    });

    test('a step that tied or changed notes while held does nothing on release', () => {
        const grid = gridHarness([NOTES]);
        grid.press(...grid.step(0));
        grid.tap(...grid.step(2));
        grid.release(...grid.step(0));
        grid.press(...grid.step(3));
        grid.tap(...grid.pad(0, 0));
        grid.release(...grid.step(3));
        expect(grid.gestures).toEqual([
            { from: 0, to: 2, type: 'tie' },
            { loop: 0, notes: ['c3', 'g3'], steps: [3], type: 'notes' },
        ]);
    });

    test('a step held past a tap changes nothing', () => {
        const grid = gridHarness([NOTES]);
        grid.tap(...grid.pad(0, 0));
        grid.press(...grid.step(1));
        grid.wait(TAP_MS + 1);
        grid.release(...grid.step(1));
        expect(grid.gestures).toEqual([]);
    });

    test('a pad pressed while a step is held adds its note or takes it off', () => {
        const grid = gridHarness([NOTES]);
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
        const grid = gridHarness([NOTES]);
        grid.press(...grid.step(0));
        grid.tap(...grid.step(2));
        grid.press(...grid.step(4));
        grid.release(...grid.step(0));
        expect(grid.gestures).toEqual([
            { from: 0, to: 2, type: 'tie' },
            { from: 0, to: 4, type: 'tie' },
        ]);
    });

    test('an earlier step pressed while one is held ties it through the end', () => {
        const grid = gridHarness([NOTES]);
        grid.press(...grid.step(3));
        grid.tap(...grid.step(1));
        grid.release(...grid.step(3));
        expect(grid.gestures).toEqual([{ from: 3, to: 1, type: 'tie' }]);
    });

    test('shift and a step set the length', () => {
        const grid = gridHarness([NOTES]);
        grid.button('shift', true);
        grid.tap(...grid.step(11));
        grid.button('shift', false);
        expect(grid.gestures).toEqual([{ length: 12, type: 'length' }]);
    });

    test('the octave buttons move the pads, and shift by a note', () => {
        const grid = gridHarness([NOTES]);
        const bottomLeft = () => {
            grid.tap(...grid.pad(0, 0));
            grid.tap(...grid.step(1));
            return grid.gestures.pop();
        };
        grid.tapButton('octaveUp');
        expect(bottomLeft()).toMatchObject({ notes: ['c4'] });
        grid.button('shift', true);
        grid.tapButton('octaveDown');
        grid.button('shift', false);
        expect(bottomLeft()).toMatchObject({ notes: ['b3'] });
    });

    test('in key, pads are notes of the scale and steps take degrees', () => {
        const grid = gridHarness([
            noteTab([rest, rest], { inKey: true, key: C_MINOR, lanes: 1 }),
        ]);
        grid.tap(...grid.pad(2, 1));
        grid.tap(...grid.step(0));
        grid.tapButton('octaveUp');
        grid.tap(...grid.pad(0, 0));
        grid.tap(...grid.step(1));
        expect(grid.gestures).toEqual([
            { loop: 0, notes: ['-2'], steps: [0], type: 'notes' },
            { loop: 0, notes: ['0'], steps: [1], type: 'notes' },
        ]);
    });
});

describe('kit mode', () => {
    test('a tapped pad picks the lane, and a tapped step toggles its hit', () => {
        const grid = gridHarness([KIT]);
        grid.tap(...kitPadKey(1));
        expect(grid.at(...kitPadKey(1))).toBe('padSelected');
        grid.tap(...grid.step(2));
        expect(grid.gestures).toEqual([
            { lane: 1, loop: 0, step: 2, type: 'toggle' },
        ]);
    });

    test('a step held past a tap changes nothing', () => {
        const grid = gridHarness([KIT]);
        grid.press(...grid.step(2));
        expect(grid.gestures).toEqual([]);
        grid.wait(TAP_MS + 1);
        grid.release(...grid.step(2));
        expect(grid.gestures).toEqual([]);
    });

    test('a pad held shows its lane, and a step pressed meanwhile sets its length', () => {
        const grid = gridHarness([KIT]);
        grid.press(...kitPadKey(2));
        expect(grid.at(...grid.step(1))).toBe('onset');
        expect(grid.at(...kitPadKey(2))).toBe('padSelected');
        grid.tap(...grid.step(5));
        grid.release(...kitPadKey(2));
        expect(grid.gestures).toEqual([{ lane: 2, length: 6, type: 'length' }]);
        // Having set a length, the pad leaves the lane chosen as it was.
        expect(grid.at(...kitPadKey(0))).toBe('padSelected');
        expect(grid.at(...grid.step(0))).toBe('onset');
    });

    test('shift and a step set the chosen lane’s length, and toggle nothing', () => {
        const grid = gridHarness([KIT]);
        grid.button('shift', true);
        grid.tap(...grid.step(3));
        grid.button('shift', false);
        expect(grid.gestures).toEqual([{ lane: 0, length: 4, type: 'length' }]);
    });

    test('the keys right of the kit pads do nothing', () => {
        const grid = gridHarness([KIT]);
        grid.tap(5, 7);
        grid.tap(...grid.step(0));
        expect(grid.gestures).toEqual([
            { lane: 0, loop: 0, step: 0, type: 'toggle' },
        ]);
    });
});

describe('the steps', () => {
    const TIED = noteTab(
        [played('c3', 3), tie, rest, played('e3,g3'), rest, rest, rest, rest],
        { key: C_MINOR },
    );

    test('light by what they play, up to the sequence’s length', () => {
        const grid = gridHarness([TIED]);
        const kinds = [0, 1, 2, 3, 7, 8].map((i) => grid.at(...stepKey(i)));
        expect(kinds).toEqual([
            'onset',
            'tail',
            'empty',
            'onset',
            'empty',
            'off',
        ]);
    });

    test('the playhead and a held step are brightest', () => {
        const grid = gridHarness([TIED], { playing: [[{ loop: 0, step: 2 }]] });
        grid.press(...stepKey(3));
        expect(grid.at(...stepKey(2))).toBe('cursor');
        expect(grid.at(...stepKey(3))).toBe('held');
    });

    test('a kit shows the chosen lane’s steps', () => {
        const grid = gridHarness([KIT]);
        grid.tap(...kitPadKey(2));
        expect(grid.at(...stepKey(1))).toBe('onset');
        expect(grid.at(...stepKey(0))).toBe('empty');
    });
});

describe('note pads', () => {
    const MINOR = noteTab([played('c3', 3), tie, rest, played('e3,g3'), rest], {
        key: C_MINOR,
    });

    test('chromatic, light the key’s notes and its root brighter', () => {
        const grid = gridHarness([MINOR]);
        // The bottom row runs from C3 a semitone a pad.
        expect(
            [0, 1, 2, 3, 4].map((col) => grid.at(...grid.pad(col, 0))),
        ).toEqual(['padRoot', 'pad', 'padLit', 'padLit', 'pad']);
        // Each row up is a fourth: F3 above C3.
        expect(grid.at(...grid.pad(0, 1))).toBe('padLit');
    });

    test('light the notes chosen, or the held step’s', () => {
        const grid = gridHarness([MINOR]);
        grid.tap(...grid.pad(1, 0));
        expect(grid.at(...grid.pad(1, 0))).toBe('padSelected');
        grid.press(...stepKey(3));
        expect(grid.at(...grid.pad(1, 0))).toBe('pad');
        expect(grid.at(...grid.pad(4, 0))).toBe('padStep');
        expect(grid.at(...grid.pad(2, 1))).toBe('padStep');
    });

    test('light the notes sounding, through a tie', () => {
        const grid = gridHarness([MINOR], {
            playing: [[{ loop: 0, step: 1 }]],
        });
        expect(grid.at(...grid.pad(0, 0))).toBe('padSounding');
        expect(grid.at(...grid.pad(3, 0))).toBe('padLit');
    });

    test('light the note held into the start from the loop before', () => {
        const held = noteTab([tie, rest, played('e3'), played('c3', 3)]);
        const grid = gridHarness([held], {
            playing: [[{ loop: 1, step: 0 }]],
        });
        expect(grid.at(...grid.pad(0, 0))).toBe('padSounding');
    });

    test('in key, every pad is a note of the scale', () => {
        const inKey: GridTab = {
            ...MINOR,
            inKey: true,
            voices: [[played('-5'), rest]],
        };
        const grid = gridHarness([inKey], {
            playing: [[{ loop: 0, step: 0 }]],
        });
        expect(
            [0, 1, 2, 3, 4, 5, 6, 7].map((col) => grid.at(...grid.pad(col, 0))),
        ).toEqual([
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
        const kit = kitTab([[played('bd')], null, [rest, played('ch')]]);
        const grid = gridHarness([kit], {
            flashing: { lanes: new Set([2]), tabs: new Set() },
        });
        expect([0, 1, 2, 3].map((lane) => grid.at(...kitPadKey(lane)))).toEqual(
            ['padSelected', 'drumPad', 'padSounding', 'drumPad'],
        );
        grid.tap(...kitPadKey(1));
        expect(grid.at(...kitPadKey(0))).toBe('drumPadHits');
    });
});

describe('the buttons and screens', () => {
    test('show the buttons a note-mode tab takes', () => {
        const grid = gridHarness([NOTES, KIT]);
        grid.button('shift', true);
        expect(grid.at(...BUTTONS.tabs)).toBe('button');
        expect(grid.at(...BUTTONS.scale)).toBe('button');
        expect(grid.at(...BUTTONS.shift)).toBe('buttonOn');
        expect(grid.at(...BUTTONS.octaveUp)).toBe('button');
    });

    test('a kit has no scale screen or octave buttons', () => {
        const grid = gridHarness([KIT]);
        expect(grid.at(...BUTTONS.scale)).toBe('off');
        expect(grid.at(...BUTTONS.octaveUp)).toBe('off');
        grid.button('scale', true);
        expect(grid.at(...stepKey(0))).toBe('onset');
    });

    test('an octave button lights only while the pads can move', () => {
        const grid = gridHarness([NOTES]);
        for (let i = 0; i < 4; i++) grid.tapButton('octaveDown');
        expect(grid.at(...BUTTONS.octaveDown)).toBe('off');
        expect(grid.at(...BUTTONS.octaveUp)).toBe('button');
    });

    test('holding tabs shows a key per tab from the top left, and a tap selects one', () => {
        const grid = gridHarness([NOTES, KIT, NOTES], {
            flashing: { lanes: new Set(), tabs: new Set([1]) },
        });
        grid.button('tabs', true);
        expect([0, 1, 2, 3].map((x) => grid.at(x, 0))).toEqual([
            'tabSelected',
            'flash',
            'tab',
            'off',
        ]);
        expect(grid.at(...BUTTONS.tabs)).toBe('buttonOn');
        grid.tap(1, 0);
        grid.tap(5, 0);
        grid.button('tabs', false);
        expect(grid.selected()).toBe(1);
        expect(grid.at(...BUTTONS.tabs)).toBe('button');
        expect(grid.gestures).toEqual([]);
    });

    test('holding scale shows the roots as a keyboard, and picks the root, in key and the scale', () => {
        const grid = gridHarness([noteTab([], { key: C_MINOR })]);
        grid.button('scale', true);
        // White keys C to B on the second row, black keys above; C minor's
        // notes lit over the rest, C brightest.
        expect([0, 1, 2, 3, 4, 5, 6].map((x) => grid.at(x, 1))).toEqual([
            'optionOn',
            'keyInScale',
            'option',
            'keyInScale',
            'keyInScale',
            'option',
            'option',
        ]);
        expect([0, 1, 2, 3, 4, 5, 6].map((x) => grid.at(x, 0))).toEqual([
            'off',
            'option',
            'keyInScale',
            'off',
            'option',
            'keyInScale',
            'keyInScale',
        ]);
        expect([
            grid.at(...KEY_MODE_KEYS.inKey),
            grid.at(...KEY_MODE_KEYS.chromatic),
        ]).toEqual(['option', 'optionOn']);
        expect([grid.at(0, 2), grid.at(1, 2)]).toEqual(['option', 'optionOn']);
        // Octaves 1 to 8 right of the keyboard, 4 when the key gives none.
        expect(Array.from({ length: 9 }, (_, i) => grid.at(7 + i, 0))).toEqual([
            'off',
            'option',
            'option',
            'option',
            'optionOn',
            'option',
            'option',
            'option',
            'option',
        ]);
        expect([1, 2, 3].map((x) => levelOf({ kind: grid.at(x, 1) }))).toEqual([
            12, 4, 12,
        ]);
        grid.tap(...octaveKey(2));
        grid.tap(...rootKey(3));
        grid.tap(...KEY_MODE_KEYS.inKey);
        grid.tap(...KEY_MODE_KEYS.chromatic);
        grid.tap(2, 2);
        grid.tap(0, 4);
        grid.tap(0, 0);
        grid.button('scale', false);
        expect(rootKey(3)).toEqual([2, 0]);
        expect(rootKey(11)).toEqual([6, 1]);
        expect(grid.gestures).toEqual([
            { octave: 2, type: 'key' },
            { root: 3, type: 'key' },
            { inKey: true, type: 'key' },
            { inKey: false, type: 'key' },
            { scale: 'dorian', type: 'key' },
        ]);
        expect(grid.at(0, 0)).toBe('empty');
    });

    test('holding struct shows the struct’s steps, where a tap turns one on and shift sets the length', () => {
        const grid = gridHarness(
            [
                noteTab([played('c3')], {
                    struct: {
                        ghosts: [],
                        stepsPerCycle: 4,
                        steps: [played('x'), rest, played('x'), rest],
                    },
                }),
            ],
            { structPlaying: { loop: 0, step: 2 } },
        );
        expect(grid.at(...BUTTONS.struct)).toBe('button');
        grid.button('struct', true);
        expect(grid.at(...BUTTONS.struct)).toBe('buttonOn');
        expect([0, 1, 2, 3, 4].map((i) => grid.at(...grid.step(i)))).toEqual([
            'onset',
            'empty',
            'cursor',
            'empty',
            'off',
        ]);
        expect(grid.at(...grid.pad(0, 0))).toBe('off');
        grid.tap(...grid.step(1));
        grid.button('shift', true);
        grid.tap(...grid.step(5));
        grid.button('shift', false);
        grid.button('struct', false);
        expect(grid.gestures).toEqual([
            { loop: 0, step: 1, struct: true, type: 'toggle' },
            { length: 6, struct: true, type: 'length' },
        ]);
        expect(grid.at(...grid.step(0))).toBe('onset');
    });

    test('a kit has no struct', () => {
        const grid = gridHarness([KIT]);
        expect(grid.at(...BUTTONS.struct)).toBe('off');
    });

    test('holding speed sets the steps’ speed and the struct’s', () => {
        const grid = gridHarness([
            noteTab([played('c3')], {
                stepsPerCycle: 16,
                struct: { ghosts: [], stepsPerCycle: 4, steps: [] },
            }),
        ]);
        grid.button('speed', true);
        const lit = (row: number) =>
            SPEEDS.flatMap((speed, x) =>
                grid.at(x, row) === 'optionOn' ? [speed] : [],
            );
        expect(lit(SPEED_ROWS.steps)).toEqual([16]);
        expect(lit(SPEED_ROWS.struct)).toEqual([4]);
        grid.tap(SPEEDS.indexOf(8), SPEED_ROWS.steps);
        grid.tap(SPEEDS.indexOf(32), SPEED_ROWS.struct);
        grid.button('speed', false);
        expect(grid.gestures).toEqual([
            { stepsPerCycle: 8, type: 'speed' },
            { stepsPerCycle: 32, struct: true, type: 'speed' },
        ]);
    });

    test('a kit’s speed screen sets the chosen lane’s speed, or with shift every lane’s', () => {
        const grid = gridHarness([
            kitTab([[played('bd')], [played('sd')]], {
                laneSpeeds: [4, 12, ...Array<number>(14).fill(4)],
            }),
        ]);
        grid.tap(...kitPadKey(1));
        grid.button('speed', true);
        expect(grid.at(SPEEDS.indexOf(12), SPEED_ROWS.steps)).toBe('optionOn');
        grid.tap(SPEEDS.indexOf(6), SPEED_ROWS.steps);
        grid.button('shift', true);
        grid.tap(SPEEDS.indexOf(8), SPEED_ROWS.steps);
        grid.button('shift', false);
        grid.button('speed', false);
        expect(grid.gestures).toEqual([
            { lane: 1, stepsPerCycle: 6, type: 'speed' },
            { stepsPerCycle: 8, type: 'speed' },
        ]);
    });

    test('speed held over struct shows its screen until let go', () => {
        const grid = gridHarness([
            noteTab([], {
                struct: { ghosts: [], stepsPerCycle: 8, steps: [] },
            }),
        ]);
        grid.button('struct', true);
        grid.button('speed', true);
        expect(grid.at(SPEEDS.indexOf(8), SPEED_ROWS.struct)).toBe('optionOn');
        grid.button('speed', false);
        expect(grid.at(...BUTTONS.struct)).toBe('buttonOn');
        expect(grid.at(SPEEDS.indexOf(8), SPEED_ROWS.struct)).toBe('off');
        expect(grid.at(...grid.step(0))).toBe('empty');
    });

    test('a screen lets go of the steps held', () => {
        const grid = gridHarness([NOTES]);
        grid.press(...grid.step(0));
        grid.tapButton('tabs');
        grid.release(...grid.step(0));
        expect(grid.at(...grid.step(0))).toBe('onset');
        expect(grid.gestures).toEqual([]);
    });

    test('letting go of every key closes a screen, and taps nothing', () => {
        const grid = gridHarness([NOTES]);
        grid.press(...grid.step(0));
        grid.root.releaseAll();
        grid.button('scale', true);
        grid.root.releaseAll();
        expect(grid.gestures).toEqual([]);
        grid.tap(...grid.step(4));
        expect(grid.at(...BUTTONS.scale)).toBe('button');
        expect(grid.at(...grid.step(0))).toBe('onset');
    });
});

describe('levels', () => {
    test('are off and four more', () => {
        const grid = gridHarness([NOTES], {
            playing: [[{ loop: 0, step: 1 }]],
        });
        expect(new Set(grid.levels())).toEqual(new Set([0, 4, 8, 12, 15]));
        expect(levelOf({ kind: 'onset' })).toBe(12);
        expect(levelOf({ kind: 'tail' })).toBe(8);
        expect(levelOf({ kind: 'cursor' })).toBe(15);
    });

    test('a frame is a level per key', () => {
        expect(gridHarness([NOTES]).levels()).toHaveLength(128);
    });
});
