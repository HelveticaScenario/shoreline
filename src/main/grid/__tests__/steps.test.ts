import { describe, expect, test } from 'vitest';

import { gridPattern } from '../../dsl/miniNotation/steps';
import { KitSteps } from '../kitSteps';
import { NoteSteps } from '../noteSteps';

/** `text`, which must be step notation in `mode`. */
function checked(text: string, mode: 'note' | 'kit'): string {
    expect(() => gridPattern(text, mode, 16), text).not.toThrow();
    return text;
}

describe('note steps', () => {
    test('the first press on an empty $grid writes a cycle of steps', () => {
        const steps = new NoteSteps('', 8);
        steps.toggle(2, 'e3');
        expect(checked(steps.text, 'note')).toBe('- - e3 - - - - -');
    });

    test('a step takes the last key, else what it held, else the note to its left', () => {
        const steps = new NoteSteps("c3 - g3'2 -", 16);
        steps.toggle(1, null);
        expect(steps.text).toBe("c3 c3 g3'2 -");
        steps.toggle(2, null);
        steps.toggle(2, null);
        expect(steps.text).toBe("c3 c3 g3'2 -");
        steps.toggle(3, 'a3', 3);
        expect(checked(steps.text, 'note')).toBe("c3 c3 g3'2 a3'3");
    });

    test('toggling on and off gives back the same string', () => {
        const source = 'c3  e3 ~\n~   g3 ~';
        const steps = new NoteSteps(source, 16);
        steps.toggle(2, 'a3');
        steps.toggle(2, null);
        expect(steps.text).toBe(source);
    });

    test('keeps the rest spelling, line breaks and spacing', () => {
        const steps = new NoteSteps('\n  c3 ~ ~ ~\n  e3 ~ ~ ~\n', 16);
        steps.toggle(1, 'd3');
        steps.setLength(12);
        expect(checked(steps.text, 'note')).toBe(
            '\n  c3 d3 ~ ~\n  e3 ~ ~ ~\n  ~ ~ ~ ~\n',
        );
    });

    test('notes held together become a stack, keeping the step’s parts', () => {
        const steps = new NoteSteps("c3'3*2? -", 16);
        steps.setNotes([0], ['c3', 'e3', 'g3']);
        steps.setNotes([1], ['a3'], 4);
        expect(checked(steps.text, 'note')).toBe("[c3'3,e3'3,g3'3]*2? a3'4");
    });

    test('reads every way a step can mark its parts', () => {
        const steps = new NoteSteps("c3?0.5*2 [c3,e3]'3 c3'.5 -", 16);
        steps.setNotes([0, 1, 2], ['g3']);
        expect(checked(steps.text, 'note')).toBe("g3?0.5*2 g3'3 g3'0.5 -");
        steps.toggle(3, null);
        expect(steps.text).toBe("g3?0.5*2 g3'3 g3'0.5 g3");
    });

    test('a tie holds a step, and turning the step off clears its tail', () => {
        const steps = new NoteSteps('c3 - - - e3', 16);
        steps.tie(0, 2);
        expect(checked(steps.text, 'note')).toBe('c3 _ _ - e3');
        steps.tie(0, 1);
        expect(steps.text).toBe('c3 _ - - e3');
        steps.toggle(0, null);
        expect(steps.text).toBe('- - - - e3');
    });

    test('shortening remembers the steps it drops', () => {
        const steps = new NoteSteps('c3 d3 e3 f3', 16);
        steps.setLength(2);
        expect(steps.text).toBe('c3 d3');
        steps.setLength(3);
        expect(steps.text).toBe('c3 d3 e3');
        steps.setLength(5);
        expect(steps.text).toBe('c3 d3 e3 f3 -');
    });
});

describe('a sequence made longer', () => {
    test('gives back the steps it dropped, where they were', () => {
        const steps = new NoteSteps('a b c d e f g h', 16);
        steps.setLength(4);
        steps.toggle(5, 'x');
        expect(steps.text).toBe('a b c d e -');
        steps.setLength(8);
        expect(steps.text).toBe('a b c d e - g h');
    });

    test('gives back no ties after a rest', () => {
        const steps = new NoteSteps('c3 _ _ _', 16);
        steps.setLength(2);
        steps.toggle(0, null);
        steps.setLength(4);
        expect(steps.text).toBe('- - - -');
    });
});

describe('kit steps', () => {
    test('a lane’s first hit writes a voice of a cycle, in kit order', () => {
        const steps = new KitSteps('', 8);
        steps.toggle(2, 0);
        steps.toggle(0, 4, 3);
        expect(checked(steps.text, 'kit')).toBe(
            "-  - - - bd'3 - - -,\nch - - - - - - -",
        );
    });

    test('keeps the columns of the voices aligned', () => {
        const source = '\n  bd -  -  - ,\n  ch ch ch ch\n';
        const steps = new KitSteps(source, 16);
        steps.toggle(2, 1, 2);
        steps.toggle(1, 2);
        expect(checked(steps.text, 'kit')).toBe(
            '\n  bd -  -  - ,\n  -  -  sd - - - - - - - - - - - - -,\n  ch -  ch ch\n',
        );
    });

    test('a voice dropped and added back keeps its line', () => {
        const source = '\n  bd - - -,\n  sd - - -\n';
        const steps = new KitSteps(source, 4);
        steps.toggle(0, 0);
        steps.toggle(0, 0);
        expect(steps.text).toBe(source);
        const one = new KitSteps('\n  bd - - -\n', 4);
        one.toggle(1, 1);
        expect(one.text).toBe('\n  bd - - -,\n  -  sd - -\n');
    });

    test('drops a voice with no hits left', () => {
        const steps = new KitSteps('bd - -,\nsd - -', 16);
        steps.toggle(1, 0);
        expect(checked(steps.text, 'kit')).toBe('bd - -');
        steps.toggle(0, 0);
        expect(steps.text).toBe('');
    });

    test('sets a lane’s own length', () => {
        const steps = new KitSteps('bd - - -,\nch ch', 16);
        steps.setLaneLength(2, 3);
        expect(checked(steps.text, 'kit')).toBe('bd - - -,\nch ch -');
        expect(steps.laneLength(2)).toBe(3);
    });
});
