import { describe, expect, test } from 'vitest';

import { gridPattern } from '../../dsl/miniNotation/steps';
import { KitSteps } from '../kitSteps';
import { NoteSteps } from '../noteSteps';
import {
    gridStepOf,
    isPlayed,
    loopEntry,
    marksOf,
    readLoop,
    withLoopEntry,
    withLoops,
    withParam,
} from '../stepToken';

/** `text`, which must be step notation in `mode`. */
function checked(text: string, mode: 'note' | 'kit'): string {
    expect(() => gridPattern(text, mode, 16), text).not.toThrow();
    return text;
}

describe('a <…> step', () => {
    test('reads as its loops, with no marks of its own', () => {
        expect(readLoop('<c3 e3>')).toEqual(['c3', 'e3']);
        expect(readLoop("<[c3,e3]'3 ->")).toEqual(["[c3,e3]'3", '-']);
        expect(readLoop('<c3 e3>*2')).toBeNull();
        expect(readLoop('<c3> <e3>')).toBeNull();
        expect(readLoop('<>')).toBeNull();
        expect(readLoop('c3')).toBeNull();
    });

    test('plays when any of its loops does', () => {
        expect(isPlayed('<- c3>')).toBe(true);
        expect(isPlayed('<- ~ _>')).toBe(false);
    });

    test('an edit reaches the entry its loop plays', () => {
        expect(loopEntry('<c3 e3 g3>', 4)).toBe('e3');
        expect(loopEntry('c3', 4)).toBe('c3');
        expect(withLoopEntry('<c3 e3>', 3, '-')).toBe('<c3 ->');
        expect(withLoopEntry('c3', 3, 'e3')).toBe('e3');
    });

    test('loops a step over a count, and back to a plain step', () => {
        expect(withLoops('c3', 3)).toBe('<c3 c3 c3>');
        expect(withLoops('<c3 e3>', 3)).toBe('<c3 e3 c3>');
        expect(withLoops('<c3 e3 g3>', 2)).toBe('<c3 e3>');
        expect(withLoops('<c3 e3>', 1)).toBe('c3');
        expect(withLoops("c3'3*2", 1)).toBe("c3'3*2");
    });

    test('draws as its loops', () => {
        expect(gridStepOf("<c3'2 ->")).toEqual({
            kind: 'loop',
            loops: [
                {
                    chance: 1,
                    kind: 'played',
                    notes: ['c3'],
                    ratchet: 1,
                    velocity: 2,
                },
                { kind: 'rest' },
            ],
        });
    });
});

describe('a step’s marks', () => {
    test('read as its ratchet and chance', () => {
        expect(marksOf('')).toEqual({ chance: 1, ratchet: 1 });
        expect(marksOf('*3?0.25')).toEqual({ chance: 0.25, ratchet: 3 });
        expect(marksOf('?')).toEqual({ chance: 0.5, ratchet: 1 });
        expect(marksOf('?.75*2')).toEqual({ chance: 0.75, ratchet: 2 });
    });

    test('set one at a time, the others kept, and null takes one off', () => {
        const step = { marks: '?0.5', notes: ['c3'], velocity: 3 };
        expect(withParam(step, 'ratchet', 2).marks).toBe('*2?0.5');
        expect(withParam(step, 'chance', null).marks).toBe('');
        expect(withParam(step, 'chance', 1 / 3).marks).toBe('?0.33');
        expect(withParam(step, 'velocity', null)).toEqual({
            ...step,
            velocity: 5,
        });
    });
});

describe('note steps', () => {
    test('a step looped plays its own step in turn, and back again', () => {
        const steps = new NoteSteps("c3'3 - e3 -", 16);
        steps.setLoops(0, 2);
        expect(checked(steps.text, 'note')).toBe("<c3'3 c3'3> - e3 -");
        steps.setLoops(0, 3);
        expect(checked(steps.text, 'note')).toBe("<c3'3 c3'3 c3'3> - e3 -");
        steps.setLoops(0, 1);
        expect(steps.text).toBe("c3'3 - e3 -");
    });

    test('a rest, a tie or a step past the end doesn’t loop', () => {
        const steps = new NoteSteps('c3 _ - -', 16);
        steps.setLoops(1, 2);
        steps.setLoops(2, 2);
        steps.setLoops(9, 2);
        expect(steps.text).toBe('c3 _ - -');
    });

    test('a toggle turns the entry its loop plays, which remembers what it held', () => {
        const steps = new NoteSteps('<c3 e3> - - -', 16);
        steps.toggle(0, null, 5, 1);
        expect(checked(steps.text, 'note')).toBe('<c3 -> - - -');
        steps.toggle(0, null, 5, 3);
        expect(steps.text).toBe('<c3 e3> - - -');
        steps.toggle(0, 'g3', 5, 0);
        steps.toggle(0, 'g3', 4, 0);
        expect(checked(steps.text, 'note')).toBe("<g3'4 e3> - - -");
    });

    test('a step’s loops turned off leave a step that plays nothing', () => {
        const steps = new NoteSteps('<c3 e3> _ -', 16);
        steps.toggle(0, null, 5, 0);
        expect(steps.text).toBe('<- e3> _ -');
        steps.toggle(0, null, 5, 1);
        expect(checked(steps.text, 'note')).toBe('<- -> - -');
    });

    test('sets a played step’s velocity, ratchet and chance', () => {
        const steps = new NoteSteps('c3 [c3,e3] - <c3 e3>', 16);
        steps.setParam(0, 'velocity', 3);
        steps.setParam(0, 'ratchet', 2);
        steps.setParam(0, 'chance', 0.5);
        expect(steps.text.split(' ')[0]).toBe("c3'3*2?0.5");
        steps.setParam(0, 'ratchet', null);
        steps.setParam(0, 'velocity', null);
        steps.setParam(1, 'velocity', 4);
        steps.setParam(3, 'ratchet', 4, 1);
        expect(checked(steps.text, 'note')).toBe(
            "c3?0.5 [c3'4,e3'4] - <c3 e3*4>",
        );
    });

    test('a rest or a step past the end takes no setting', () => {
        const steps = new NoteSteps('c3 - _', 16);
        steps.setParam(1, 'velocity', 3);
        steps.setParam(2, 'velocity', 3);
        steps.setParam(5, 'velocity', 3);
        expect(steps.text).toBe('c3 - _');
    });
});

describe('kit steps', () => {
    test('a hit looped plays its own hit in turn, and back again', () => {
        const steps = new KitSteps("bd - bd'2 -", 16);
        steps.setLoops(0, 2, 2);
        expect(checked(steps.text, 'kit')).toBe("bd - <bd'2 bd'2> -");
        steps.setLoops(0, 2, 1);
        expect(steps.text).toBe("bd - bd'2 -");
        steps.setLoops(0, 1, 2);
        steps.setLoops(3, 0, 2);
        expect(steps.text).toBe("bd - bd'2 -");
    });

    test('a toggle turns the entry its loop plays, which remembers what it held', () => {
        const steps = new KitSteps('bd - <bd -> -', 16);
        steps.toggle(0, 2, 3, 1);
        expect(checked(steps.text, 'kit')).toBe("bd - <bd bd'3> -");
        steps.toggle(0, 2, 5, 0);
        expect(steps.text).toBe("bd - <- bd'3> -");
        steps.toggle(0, 2, 5, 3);
        steps.toggle(0, 2, 5, 5);
        expect(steps.text).toBe("bd - <- bd'3> -");
    });

    test('sets a hit’s velocity, ratchet and chance, keeping the columns', () => {
        const steps = new KitSteps('bd     -      -,\nsd     sd     -', 16);
        steps.setParam(1, 1, 'ratchet', 3);
        steps.setParam(0, 0, 'velocity', 2.5);
        expect(checked(steps.text, 'kit')).toBe(
            "bd'2.5 -      -,\nsd     sd*3   -",
        );
        steps.setParam(1, 1, 'ratchet', null);
        steps.setParam(1, 0, 'chance', 0.5);
        expect(checked(steps.text, 'kit')).toBe(
            "bd'2.5 -      -,\nsd?0.5 sd     -",
        );
        steps.setParam(0, 1, 'velocity', 2);
        steps.setParam(2, 0, 'velocity', 2);
        expect(steps.text).toBe("bd'2.5 -      -,\nsd?0.5 sd     -");
    });
});
