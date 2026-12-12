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
    readLoop,
    withLoopEntry,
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

    test('draws as its loops', () => {
        expect(gridStepOf("<c3'2 ->")).toEqual({
            kind: 'loop',
            loops: [
                {
                    kind: 'played',
                    notes: ['c3'],
                    velocity: 2,
                },
                { kind: 'rest' },
            ],
        });
    });
});

describe('note steps', () => {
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

    test('a note map rewrites every note, keeping the rest of each step', () => {
        const steps = notes("c3'3 - [e3,g3]*2 _ <c3 ->", 16);
        steps.setLength(2);
        steps.mapNotes((note) => [note.replace('3', '4')]);
        steps.setLength(5);
        expect(checked(steps, 'note')).toBe("c4'3 - [e4,g4]*2 _ <c4 ->");
    });
});

describe('kit steps', () => {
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
