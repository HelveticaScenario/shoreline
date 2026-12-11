import { describe, expect, test } from 'vitest';

import { gridPattern } from '../../dsl/miniNotation/steps';
import { KitSteps } from '../kitSteps';
import { NoteSteps } from '../noteSteps';
import {
    inLines,
    readGridText,
    splitVoices,
    stepsPerLine,
} from '../stepLayout';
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

/** A model of `steps` at `n` steps to a cycle. */
const notes = (steps: string, n = 16) => new NoteSteps(`<${steps}>*${n}`);
const kit = (steps: string, n = 16) => new KitSteps(`<${steps}>*${n}`);

/** The steps of a model's `<steps>*N` string, a voice to a line, whatever
 *  its layout. */
const inner = ({ text }: { text: string }): string =>
    splitVoices(readGridText(text)?.steps ?? text)
        .filter((tokens) => tokens.length > 0)
        .map((tokens) => tokens.join(' '))
        .join(',\n');

/** The steps of `model`, whose string must be step notation in `mode`. */
function checked(model: { text: string }, mode: 'note' | 'kit'): string {
    expect(() => gridPattern(model.text, mode), model.text).not.toThrow();
    return inner(model);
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
        const steps = notes("c3'3 - e3 -", 16);
        steps.setLoops(0, 2);
        expect(checked(steps, 'note')).toBe("<c3'3 c3'3> - e3 -");
        steps.setLoops(0, 3);
        expect(checked(steps, 'note')).toBe("<c3'3 c3'3 c3'3> - e3 -");
        steps.setLoops(0, 1);
        expect(inner(steps)).toBe("c3'3 - e3 -");
    });

    test('a rest, a tie or a step past the end doesn’t loop', () => {
        const steps = notes('c3 _ - -', 16);
        steps.setLoops(1, 2);
        steps.setLoops(2, 2);
        steps.setLoops(9, 2);
        expect(inner(steps)).toBe('c3 _ - -');
    });

    test('a toggle turns the entry its loop plays, which remembers what it held', () => {
        const steps = notes('<c3 e3> - - -', 16);
        steps.toggle(0, null, 5, 1);
        expect(checked(steps, 'note')).toBe('<c3 -> - - -');
        steps.toggle(0, null, 5, 3);
        expect(inner(steps)).toBe('<c3 e3> - - -');
        steps.toggle(0, 'g3', 5, 0);
        steps.toggle(0, 'g3', 4, 0);
        expect(checked(steps, 'note')).toBe("<g3'4 e3> - - -");
    });

    test('a step’s loops turned off leave a step that plays nothing', () => {
        const steps = notes('<c3 e3> _ -', 16);
        steps.toggle(0, null, 5, 0);
        expect(inner(steps)).toBe('<- e3> _ -');
        steps.toggle(0, null, 5, 1);
        expect(checked(steps, 'note')).toBe('<- -> - -');
    });

    test('sets a played step’s velocity, ratchet and chance', () => {
        const steps = notes('c3 [c3,e3] - <c3 e3>', 16);
        steps.setParam(0, 'velocity', 3);
        steps.setParam(0, 'ratchet', 2);
        steps.setParam(0, 'chance', 0.5);
        expect(inner(steps).split(' ')[0]).toBe("c3'3*2?0.5");
        steps.setParam(0, 'ratchet', null);
        steps.setParam(0, 'velocity', null);
        steps.setParam(1, 'velocity', 4);
        steps.setParam(3, 'ratchet', 4, 1);
        expect(checked(steps, 'note')).toBe("c3?0.5 [c3'4,e3'4] - <c3 e3*4>");
    });

    test('a rest or a step past the end takes no setting', () => {
        const steps = notes('c3 - _', 16);
        steps.setParam(1, 'velocity', 3);
        steps.setParam(2, 'velocity', 3);
        steps.setParam(5, 'velocity', 3);
        expect(inner(steps)).toBe('c3 - _');
    });
});

describe('kit steps', () => {
    test('a hit looped plays its own hit in turn, and back again', () => {
        const steps = kit("bd - bd'2 -", 16);
        steps.setLoops(0, 2, 2);
        expect(checked(steps, 'kit')).toBe("bd - <bd'2 bd'2> -");
        steps.setLoops(0, 2, 1);
        expect(inner(steps)).toBe("bd - bd'2 -");
        steps.setLoops(0, 1, 2);
        steps.setLoops(3, 0, 2);
        expect(inner(steps)).toBe("bd - bd'2 -");
    });

    test('a toggle turns the entry its loop plays, which remembers what it held', () => {
        const steps = kit('bd - <bd -> -', 16);
        steps.toggle(0, 2, 3, 1);
        expect(checked(steps, 'kit')).toBe("bd - <bd bd'3> -");
        steps.toggle(0, 2, 5, 0);
        expect(inner(steps)).toBe("bd - <- bd'3> -");
        steps.toggle(0, 2, 5, 3);
        steps.toggle(0, 2, 5, 5);
        expect(inner(steps)).toBe("bd - <- bd'3> -");
    });

    test('sets a hit’s velocity, ratchet and chance', () => {
        const steps = kit('bd - -,\nsd sd -', 16);
        steps.setParam(1, 1, 'ratchet', 3);
        steps.setParam(0, 0, 'velocity', 2.5);
        expect(checked(steps, 'kit')).toBe("bd'2.5 - -,\nsd sd*3 -");
        steps.setParam(1, 1, 'ratchet', null);
        steps.setParam(1, 0, 'chance', 0.5);
        expect(checked(steps, 'kit')).toBe("bd'2.5 - -,\nsd?0.5 sd -");
        steps.setParam(0, 1, 'velocity', 2);
        steps.setParam(2, 0, 'velocity', 2);
        expect(inner(steps)).toBe("bd'2.5 - -,\nsd?0.5 sd -");
    });
});

describe('steps laid out in lines', () => {
    test('a line holds a cycle, or an even part of one', () => {
        expect(stepsPerLine(8)).toBe(8);
        expect(stepsPerLine(16)).toBe(16);
        expect(stepsPerLine(24)).toBe(12);
        expect(stepsPerLine(32)).toBe(16);
        expect(stepsPerLine(17)).toBe(16);
    });

    test('each kit lane starts a line, its steps in columns', () => {
        expect(inLines('<bd - bd -, - sd*2 - sd>*4', 4)).toBe(
            '\n  <\n    bd -    bd -,\n    -  sd*2 -  sd\n  >*4\n',
        );
    });

    test('a long note lane wraps a line per cycle', () => {
        expect(inLines('<c3 - e3 - g3 - - ->*4', 4)).toBe(
            '\n  <\n    c3 - e3 -\n    g3 - -  -\n  >*4\n',
        );
    });

    test('one voice that fits a line is written on one line', () => {
        expect(inLines('<c3 - e3 ->*4', 4)).toBe('<c3 - e3 ->*4');
        expect(inLines('\n  <\n    c3  -\n  e3 ->*4\n', 4)).toBe(
            '<c3 - e3 ->*4',
        );
    });

    test('a layout written by hand is laid out afresh', () => {
        expect(inLines('<bd -\n, sd ->*4', 4)).toBe(
            '\n  <\n    bd -,\n    sd -\n  >*4\n',
        );
    });
});

describe('copied steps', () => {
    test('a note step is copied as written, past the end too', () => {
        const steps = notes("c3'3*2 - e3 _", 4);
        steps.paste(0, 1);
        expect(inner(steps)).toBe("c3'3*2 c3'3*2 e3 _");
        steps.paste(2, 5);
        expect(inner(steps)).toBe("c3'3*2 c3'3*2 e3 _ - e3");
    });

    test('a rest copied into a tie ends it', () => {
        const steps = notes('c3 _ _ -', 4);
        steps.paste(3, 1);
        expect(inner(steps)).toBe('c3 - - -');
    });

    test('a page of notes is copied onto the next, lengthened to its last note', () => {
        const steps = notes('c3 - e3 -', 4);
        steps.pastePage(0, 4, 4);
        expect(inner(steps)).toBe('c3 - e3 - c3 - e3');
    });

    test('a kit hit copied to another lane plays that lane', () => {
        const steps = kit("bd'3 - - -", 4);
        steps.paste(0, 0, 1, 2);
        expect(inner(steps)).toBe("bd'3 - - -,\n- - sd'3 -");
    });

    test('a kit page is copied lane by lane; a shorter lane keeps looping', () => {
        const steps = kit('bd - - - - - - -,\nsd -', 8);
        steps.pastePage(0, 8, 8);
        expect(inner(steps)).toBe('bd - - - - - - - bd,\nsd -');
    });
});
