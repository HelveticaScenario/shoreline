import { describe, expect, test } from 'vitest';

import { gridPattern } from '../miniNotation/steps';
import { execPatch, findModules } from './patchQueries';

/** The error `$grid` gives for `steps` in `mode`. */
function stepError(steps: string, mode: 'note' | 'kit' = 'note'): string {
    try {
        gridPattern(steps, mode, 16);
    } catch (error) {
        return (error as Error).message;
    }
    throw new Error(`\`${steps}\` is step notation`);
}

describe('step notation', () => {
    test.each([
        '',
        'c3 - e3 _ g3 ~',
        "x c3:M7 [c3,e3,g3] [c3'3,e3'2] c3'4*2?0.5",
        '<c3 e3> c3*3 c3*4 g3?',
        '0 1.5 440hz',
        "c3?0.5*2 [c3,e3]'3 c3'.5 <c3 [c3,e3]>*2",
    ])('a note-mode $grid plays `%s`', (steps) => {
        expect(() => gridPattern(steps, 'note', 16)).not.toThrow();
    });

    test.each(['bd - bd -, ch*2 ch?', "bd'3 <bd -> -, oh", 'bd, sd, ch, oh'])(
        'a kit-mode $grid plays `%s`',
        (steps) => {
            expect(() => gridPattern(steps, 'kit', 16)).not.toThrow();
        },
    );

    test.each([
        [
            'c3@2 e3',
            "`c3@2` isn't step notation: hold a step into the next with `_`, as in `c3 _`",
        ],
        [
            'c3 [c3 e3]',
            "`[c3 e3]` isn't step notation: give each note a step of its own, and raise `stepsPerCycle` for shorter steps",
        ],
        [
            'c3!2',
            "`c3!2` isn't step notation: write each step out, as in `c3 c3`",
        ],
        [
            'c3|e3',
            "`c3|e3` isn't step notation: `?` gives a step a chance to play, as in `c3?0.5`",
        ],
        [
            'c3/2',
            "`c3/2` isn't step notation: hold a step into the next with `_`, as in `c3 _`",
        ],
        [
            'c3*8',
            "`c3*8` isn't step notation: a ratchet is `*2`, `*3` or `*4`; for more steps, raise `stepsPerCycle`",
        ],
        [
            'c3 . e3 g3',
            "`.` isn't step notation: write the steps out without `.`",
        ],
        ['c3 . e3', "`.` isn't step notation: write the steps out without `.`"],
        ...['c3.e3', 'c3.5', 'c3. e3', 'c3 .e3'].map((steps) => [
            steps,
            "`.` isn't step notation: write the steps out without `.`",
        ]),
        [
            'c3 * 2 e3',
            "`c3 * 2 e3` isn't step notation: write each step as one word, its marks against it, as in `c3'4*2?0.5`",
        ],
        [
            '<<c3 e3> g3>',
            "`<c3 e3>` isn't step notation: write the step each loop plays, as in `<c3 c3 e3>`",
        ],
        [
            '<c3*2 e3>*2',
            "`c3*2` isn't step notation: a step takes one ratchet and one chance, as in `c3*2?0.5`",
        ],
        [
            '[c3*2,e3]',
            "`c3*2` isn't step notation: a stack holds notes, as in `[c3,e3]`; mark the stack, as in `[c3,e3]*2`",
        ],
        [
            'x(3,100000)',
            "`x(3,100000)` isn't step notation: write its hits out as steps",
        ],
        [
            '[c3 e3,g3]',
            "`c3 e3` isn't step notation: give each note a step of its own, and raise `stepsPerCycle` for shorter steps",
        ],
        [
            'c3 {e3 g3}',
            "`{e3 g3}` isn't step notation: write each step out, one note or rest per step",
        ],
        [
            '{c3 e3}%4',
            "`{c3 e3}%4` isn't step notation: write each step out, one note or rest per step",
        ],
        [
            '[c3 e3](3,8)',
            "`[c3 e3](3,8)` isn't step notation: write it out as `[c3 e3] - - [c3 e3] - - [c3 e3] -`",
        ],
        [
            'c3*4*4',
            "`c3*4*4` isn't step notation: a step takes one ratchet and one chance, as in `c3*2?0.5`",
        ],
        [
            'c3?0.5?0.5',
            "`c3?0.5?0.5` isn't step notation: a step takes one ratchet and one chance, as in `c3*2?0.5`",
        ],
        [
            'x(3,8)',
            "`x(3,8)` isn't step notation: write it out as `x - - x - - x -`",
        ],
        [
            'x(3,8,2)',
            "`x(3,8,2)` isn't step notation: write it out as `x - x - - x - -`",
        ],
        ['bd sd', "`bd` names a kit hit: give this `$grid` `{ mode: 'kit' }`"],
        [
            'c3, e3',
            "`,` separates the voices of a kit-mode `$grid`: put notes that play together in one step, as in `[c3,e3]`, or set `{ mode: 'kit' }`",
        ],
    ])('a note-mode $grid refuses `%s`', (steps, message) => {
        expect(stepError(steps)).toBe(message);
    });

    test.each([
        [
            'bd sd',
            'a kit voice plays one hit, but this one plays `bd` and `sd`: give `sd` a voice of its own',
        ],
        ['bd -, sd sd, bd', '`bd` has two voices: write its steps in one'],
        [
            'bd _',
            "`bd _` isn't step notation: a kit hit has no length, so leave out the `_`",
        ],
        [
            '[bd,sd]',
            "`[bd,sd]` isn't step notation: each kit hit is a step of its own voice: put the hits in separate voices",
        ],
        [
            'c3',
            "a kit step is its voice's hit (bd sd ch oh cp rs lt ht) or a rest, not `c3`",
        ],
        ['tom', "`tom` isn't in the kit: bd sd ch oh cp rs lt ht"],
        [
            '<bd, sd>',
            "a `,` inside brackets isn't a voice of its own: write the voices side by side, as in `bd - -, - sd -`",
        ],
        [
            'bd -, - -',
            'a kit voice plays its hit at least once: leave out a voice of rests',
        ],
    ])('a kit-mode $grid refuses `%s`', (steps, message) => {
        expect(stepError(steps, 'kit')).toBe(message);
    });
});

describe('$grid', () => {
    test('plays its steps through a $cycle named in call order', () => {
        const patch = execPatch(
            "a: $sine($grid('c3 e3'))\nb: $sine($grid('g3', { lanes: 2 }))",
        );
        const cycles = findModules(patch, '$cycle');
        expect(cycles.map(({ id }) => id)).toEqual(['$grid-1', '$grid-2']);
        expect(cycles.map(({ params }) => params.lanes)).toEqual([1, 2]);
        expect(cycles[0].params.pattern).toMatchObject({
            __kind: 'StepPattern',
            source: 'c3 e3',
            steps_per_cycle: 16,
        });
    });

    test('highlights the steps string', () => {
        const source = "a: $sine($grid('c3 e3', { stepsPerCycle: 8 }))";
        const [cycle] = findModules(execPatch(source), '$cycle');
        const spans = cycle.params.__argument_spans as Record<
            string,
            { start: number; end: number }
        >;
        expect(source.slice(spans.pattern.start, spans.pattern.end)).toBe(
            "'c3 e3'",
        );
    });

    test('a kit-mode $grid plays each hit on its own lane', () => {
        const patch = execPatch(
            "const d = $grid('bd -, ch ch', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.pattern).toMatchObject({ __kind: 'KitPattern' });
    });

    test('an empty $grid plays nothing', () => {
        expect(() => execPatch('a: $sine($grid())')).not.toThrow();
    });

    test.each([
        ["$grid('c3', { mode: 'kit', lanes: 2 })", 'leave out lanes'],
        ["$grid('c3', { lanes: 65 })", 'lanes is a whole number from 1 to 64'],
        [
            "$grid('c3', { stepsPerCycle: 0 })",
            'stepsPerCycle is a whole number from 1 to 256',
        ],
        [
            "$grid('c3', { stepsPerCycle: 2 ** 32 })",
            'stepsPerCycle is a whole number from 1 to 256',
        ],
        ["$grid('c3', { mode: 'drums' })", "mode is 'note' or 'kit'"],
        ["const s = 'c3'\na: $sine($grid(s))", 'write its steps as a string'],
        ['a: $sine($grid(`c3 ${"e3"}`))', 'write its steps as a string'],
        ["const s = ''\na: $sine($grid(s))", 'write its steps as a string'],
        [
            "a: $sine($grid(undefined, { mode: 'kit' }))",
            'write its steps as a string',
        ],
        [
            "const g = () => $grid('c3')\na: $sine(g())\nb: $saw(g())",
            'this call already made a $grid',
        ],
        ["a: $sine($grid('[c3,e3]'))", 'set `{ lanes: 2 }`'],
    ])('refuses %s', (call, message) => {
        const source = call.includes(':') ? call : `a: $sine(${call})`;
        expect(() => execPatch(source)).toThrow(message);
    });
});
