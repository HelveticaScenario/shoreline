import { describe, expect, test } from 'vitest';

import { gridPattern } from '../../dsl/miniNotation/steps';
import { KitSteps } from '../kitSteps';
import { NoteSteps } from '../noteSteps';
import { readGridText, splitVoices } from '../stepLayout';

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

describe('a step model’s string', () => {
    test('is the whole `<steps>*N` string', () => {
        const steps = new NoteSteps('<c3 - - ->*8');
        steps.toggle(2, 'e3');
        expect(steps.text).toBe('<c3 - e3 ->*8');
        const drums = new KitSteps('<bd - - ->*4');
        drums.toggle(0, 2);
        expect(drums.text).toBe('<bd - bd ->*4');
    });

    test('from an empty string is empty until a step is written, then plays 16 steps to a cycle', () => {
        const steps = new NoteSteps('');
        expect(steps.text).toBe('');
        steps.toggle(0, 'c3');
        expect(steps.text).toMatch(/^<c3( -)*>\*16$/);
        const drums = new KitSteps('');
        expect(drums.text).toBe('');
    });
});

describe('note steps', () => {
    test('the first press on an empty $grid writes a cycle of steps', () => {
        const steps = notes('', 8);
        steps.toggle(2, 'e3');
        expect(checked(steps, 'note')).toBe('- - e3 - - - - -');
    });

    test('a step takes the last key, else what it held, else the note to its left', () => {
        const steps = notes("c3 - g3'2 -", 16);
        steps.toggle(1, null);
        expect(inner(steps)).toBe("c3 c3 g3'2 -");
        steps.toggle(2, null);
        steps.toggle(2, null);
        expect(inner(steps)).toBe("c3 c3 g3'2 -");
        steps.toggle(3, 'a3', 3);
        expect(checked(steps, 'note')).toBe("c3 c3 g3'2 a3'3");
    });

    test('toggling on and off gives back the same steps', () => {
        const steps = notes("c3'3*2 e3 ~ g3 ~", 16);
        steps.toggle(0, null);
        steps.toggle(0, null);
        expect(inner(steps)).toBe("c3'3*2 e3 ~ g3 ~");
    });

    test('keeps the rest spelling, laying the steps out by inLines', () => {
        const steps = notes('\n  c3 ~ ~ ~\n  e3 ~ ~ ~\n', 16);
        steps.toggle(1, 'd3');
        steps.setLength(12);
        expect(steps.text).toBe('<c3 d3 ~ ~ e3 ~ ~ ~ ~ ~ ~ ~>*16');
        const long = notes('c3 ~', 32);
        long.setLength(20);
        expect(long.text).toBe(
            '\n  <\n    c3 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~\n    ~  ~ ~ ~\n  >*32\n',
        );
    });

    test('notes held together become a stack, keeping the step’s parts', () => {
        const steps = notes("c3'3*2? -", 16);
        steps.setNotes([0], ['c3', 'e3', 'g3']);
        steps.setNotes([1], ['a3'], 4);
        expect(checked(steps, 'note')).toBe("[c3'3,e3'3,g3'3]*2? a3'4");
    });

    test('reads every way a step can mark its parts', () => {
        const steps = notes("c3?0.5*2 [c3,e3]'3 c3'.5 -", 16);
        steps.setNotes([0, 1, 2], ['g3']);
        expect(checked(steps, 'note')).toBe("g3?0.5*2 g3'3 g3'0.5 -");
        steps.toggle(3, null);
        expect(inner(steps)).toBe("g3?0.5*2 g3'3 g3'0.5 g3");
    });

    test('a tie holds a step, and turning the step off clears its tail', () => {
        const steps = notes('c3 - - - e3', 16);
        steps.tie(0, 2);
        expect(checked(steps, 'note')).toBe('c3 _ _ - e3');
        steps.tie(0, 1);
        expect(inner(steps)).toBe('c3 _ - - e3');
        steps.toggle(0, null);
        expect(inner(steps)).toBe('- - - - e3');
    });

    test('a tie to an earlier step holds the note through the last step into the first', () => {
        const steps = notes('c3 - - e3 - -', 16);
        steps.tie(3, 1);
        expect(checked(steps, 'note')).toBe('_ _ - e3 _ _');
        steps.tie(3, 0);
        expect(inner(steps)).toBe('_ - - e3 _ _');
        steps.toggle(3, null);
        expect(inner(steps)).toBe('- - - - - -');
    });

    test('a tie held into the start goes when the last step stops holding it', () => {
        const steps = notes('_ c3 e3 _', 16);
        steps.setLength(5);
        expect(checked(steps, 'note')).toBe('- c3 e3 _ -');
    });

    test('shortening remembers the steps it drops', () => {
        const steps = notes('c3 d3 e3 f3', 16);
        steps.setLength(2);
        expect(inner(steps)).toBe('c3 d3');
        steps.setLength(3);
        expect(inner(steps)).toBe('c3 d3 e3');
        steps.setLength(5);
        expect(inner(steps)).toBe('c3 d3 e3 f3 -');
    });
});

describe('a sequence made longer', () => {
    test('gives back the steps it dropped, where they were', () => {
        const steps = notes('a b c d e f g h', 16);
        steps.setLength(4);
        steps.toggle(5, 'x');
        expect(inner(steps)).toBe('a b c d e -');
        steps.setLength(8);
        expect(inner(steps)).toBe('a b c d e - g h');
    });

    test('gives back no ties after a rest', () => {
        const steps = notes('c3 _ _ _', 16);
        steps.setLength(2);
        steps.toggle(0, null);
        steps.setLength(4);
        expect(inner(steps)).toBe('- - - -');
    });
});

describe('kit steps', () => {
    test('a lane’s first hit writes a voice of a cycle, in kit order', () => {
        const steps = kit('', 8);
        steps.toggle(2, 0);
        steps.toggle(0, 4, 3);
        expect(checked(steps, 'kit')).toBe(
            "- - - - bd'3 - - -,\nch - - - - - - -",
        );
    });

    test('lines the voices up in columns', () => {
        const steps = kit('bd - - -,\nch ch ch ch', 4);
        steps.toggle(2, 1, 2);
        steps.toggle(1, 2);
        expect(steps.text).toBe(
            '\n  <\n    bd - -  -,\n    -  - sd -,\n    ch - ch ch\n  >*4\n',
        );
    });

    test('a voice dropped and added back takes its place in kit order', () => {
        const steps = kit('bd - - -,\nsd - - -', 4);
        steps.toggle(0, 0);
        steps.toggle(0, 0);
        expect(inner(steps)).toBe('bd - - -,\nsd - - -');
        const one = kit('sd - - -', 4);
        one.toggle(0, 1);
        expect(inner(one)).toBe('- bd - -,\nsd - - -');
    });

    test('drops a voice with no hits left', () => {
        const steps = kit('bd - -,\nsd - -', 16);
        steps.toggle(1, 0);
        expect(checked(steps, 'kit')).toBe('bd - -');
        steps.toggle(0, 0);
        expect(inner(steps)).toBe('');
    });

    test('sets a lane’s own length', () => {
        const steps = kit('bd - - -,\nch ch', 16);
        steps.setLaneLength(2, 3);
        expect(checked(steps, 'kit')).toBe('bd - - -,\nch ch -');
    });

    test('an empty lane keeps the length it is given, and its first hit takes it', () => {
        const steps = kit('bd - - -', 16);
        steps.setLaneLength(1, 6);
        expect(inner(steps)).toBe('bd - - -');
        expect(steps.gridVoices[1]).toHaveLength(6);
        steps.toggle(1, 2);
        expect(checked(steps, 'kit')).toBe('bd - - -,\n- - sd - - -');
    });

    test('a lane whose last hit goes keeps its length', () => {
        const steps = kit('bd - -,\nsd - - - -', 16);
        steps.toggle(1, 0);
        expect(steps.gridVoices[1]).toHaveLength(5);
        steps.toggle(1, 1);
        expect(inner(steps)).toBe('bd - -,\n- sd - - -');
    });
});

describe('kit lane speeds', () => {
    test('a lane at its own speed is written as a <steps>*N of its own', () => {
        const steps = kit('bd - - -,\nch ch ch', 4);
        steps.setStepsPerCycle(3, 2);
        expect(steps.text).toBe('\n  <bd - - ->*4,\n  <ch ch ch>*3\n');
        expect(() => gridPattern(steps.text, 'kit')).not.toThrow();
        expect(steps.laneSpeeds.slice(0, 3)).toEqual([4, 4, 3]);
        const read = new KitSteps(steps.text);
        expect(read.laneSpeeds.slice(0, 3)).toEqual([4, 4, 3]);
        expect(read.text).toBe(steps.text);
    });

    test('every lane at one speed is one <steps>*N again', () => {
        const steps = new KitSteps('<bd - - ->*4, <ch ch ch ch>*3');
        steps.setStepsPerCycle(8);
        expect(steps.text).toBe(
            '\n  <\n    bd -  -  -,\n    ch ch ch ch\n  >*8\n',
        );
    });

    test('lanes keep kit order, and new lanes take the speed most lanes play', () => {
        const steps = new KitSteps('<ch ch ch>*3, <bd - - -, - - sd ->*4');
        expect(steps.stepsPerCycle).toBe(4);
        steps.toggle(1, 0);
        expect(steps.text).toBe(
            '\n  <\n    bd - -  -,\n    sd - sd -\n  >*4,\n  <ch ch ch>*3\n',
        );
    });

    test('an empty lane keeps the speed it is given, and its first hit takes it', () => {
        const steps = kit('bd - - -', 4);
        steps.setStepsPerCycle(6, 1);
        expect(steps.text).toBe('<bd - - ->*4');
        expect(steps.laneSpeeds[1]).toBe(6);
        steps.toggle(1, 0);
        expect(steps.text).toBe('\n  <bd - - ->*4,\n  <sd - - - - ->*6\n');
    });

    test('groups too long for a line are laid out a voice to a line', () => {
        const steps = kit('bd - - - - - - - - - - - - - - -', 16);
        steps.setStepsPerCycle(12, 2);
        steps.toggle(2, 0);
        expect(steps.text).toBe(
            '\n  <bd - - - - - - - - - - - - - - ->*16,\n  <ch - - - - - - - - - - ->*12\n',
        );
        expect(new KitSteps(steps.text).laneSpeeds[2]).toBe(12);
    });
});
