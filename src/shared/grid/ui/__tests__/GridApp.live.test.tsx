import { describe, expect, test } from 'vitest';

import { kitPadKey } from '../../layout';
import { kitTab, noteTab, played, rest } from '../../__tests__/fixtures';
import { gridHarness } from './harness';

const NOTES = noteTab([played('c3'), rest, rest, played('e3,g3', 2), rest]);
const KIT = kitTab([
    [played('bd'), rest, rest, rest],
    [rest, played('sd')],
]);

describe('live', () => {
    test('a pad plays nothing until live is on', () => {
        const grid = gridHarness([NOTES]);
        grid.tap(...grid.pad(0, 0));
        expect(grid.lives).toEqual([]);
        expect(grid.at(...grid.pad(0, 0))).toBe('padSelected');
    });

    test('a note pad sounds its note from press to release, and still picks it', () => {
        const grid = gridHarness([NOTES]);
        grid.tapButton('live');
        expect(grid.at(...grid.pad(0, 0))).not.toBe('padSelected');
        grid.press(...grid.pad(0, 0));
        expect(grid.lives).toHaveLength(1);
        const [on] = grid.lives;
        expect(on).toMatchObject({ id: NOTES.id, kit: false, on: true });
        grid.release(...grid.pad(0, 0));
        expect(grid.lives[1]).toEqual({ ...on, on: false });
        expect(grid.at(...grid.pad(0, 0))).toBe('padSelected');
    });

    test('a kit pad sounds its lane', () => {
        const grid = gridHarness([KIT]);
        grid.tapButton('live');
        grid.tap(...kitPadKey(1));
        expect(grid.lives).toEqual([
            { id: KIT.id, key: 1, kit: true, on: true },
            { id: KIT.id, key: 1, kit: true, on: false },
        ]);
    });

    test('a pad lets go of the note it started after the octave moves', () => {
        const grid = gridHarness([NOTES]);
        grid.tapButton('live');
        grid.press(...grid.pad(0, 0));
        grid.tapButton('octaveUp');
        grid.release(...grid.pad(0, 0));
        expect(grid.lives[1]).toEqual({ ...grid.lives[0], on: false });
    });

    test('turning live off or showing a screen lets go of every note', () => {
        const grid = gridHarness([NOTES]);
        grid.tapButton('live');
        grid.press(...grid.pad(0, 0));
        grid.press(...grid.pad(1, 0));
        grid.tapButton('live');
        expect(grid.lives.map((n) => n.on)).toEqual([true, true, false, false]);
        grid.release(...grid.pad(0, 0));
        grid.release(...grid.pad(1, 0));
        expect(grid.lives).toHaveLength(4);

        grid.tapButton('live');
        grid.press(...grid.pad(0, 0));
        grid.button('scale', true);
        expect(grid.lives.at(-1)).toMatchObject({ on: false });
        expect(grid.lives).toHaveLength(6);
    });
});
