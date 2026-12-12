import { describe, expect, test } from 'vitest';

import { gridPattern } from '../miniNotation/steps';
import { execPatch, findModules } from './patchQueries';

/** `steps` as a `$grid` string playing `n` steps to a cycle. */
function grid(steps: string, n = 16): string {
    return `<${steps}>*${n}`;
}

/** The error `$grid` gives for the string `source` in `mode`. */
function gridError(source: string, mode: 'note' | 'kit' = 'note'): string {
    try {
        gridPattern(source, mode);
    } catch (error) {
        return (error as Error).message;
    }
    throw new Error(`\`${source}\` is step notation`);
}

/** The error `$grid` gives for `steps` at 16 steps to a cycle in `mode`. */
function stepError(steps: string, mode: 'note' | 'kit' = 'note'): string {
    return gridError(grid(steps), mode);
}

describe('step notation', () => {
    test('an empty $grid plays nothing', () => {
        expect(() => gridPattern('', 'note')).not.toThrow();
        expect(() => gridPattern('', 'kit')).not.toThrow();
    });

    test.each([
        'c3 - e3 _ g3 ~',
        "x c3:M7 [c3,e3,g3] [c3'3,e3'2] c3'4*2?0.5",
        '<c3 e3> c3*3 c3*4 g3?',
        '0 1.5 440hz',
        "c3?0.5*2 [c3,e3]'3 c3'.5 <c3 [c3,e3]>*2",
    ])('a note-mode $grid plays `%s`', (steps) => {
        expect(() => gridPattern(grid(steps), 'note')).not.toThrow();
    });

    test.each(['bd - bd -, ch*2 ch?', "bd'3 <bd -> -, oh", 'bd, sd, ch, oh'])(
        'a kit-mode $grid plays `%s`',
        (steps) => {
            expect(() => gridPattern(grid(steps), 'kit')).not.toThrow();
        },
    );

    test.each([
        [
            'c3@2 e3',
            "`c3@2` isn't step notation: hold a step into the next with `_`, as in `c3 _`",
        ],
        [
            'c3 [c3 e3]',
            "`[c3 e3]` isn't step notation: give each note a step of its own, and raise N in `<…>*N` for shorter steps",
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
            "`c3*8` isn't step notation: a ratchet is `*2`, `*3` or `*4`; for more steps, raise N in `<…>*N`",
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
            "`c3 e3` isn't step notation: give each note a step of its own, and raise N in `<…>*N` for shorter steps",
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
            "a kit step is its voice's hit (bd sd ch oh cp rs lt ht mt cr rd cb sh ma cl pc) or a rest, not `c3`",
        ],
        [
            'tom',
            "`tom` isn't in the kit: bd sd ch oh cp rs lt ht mt cr rd cb sh ma cl pc",
        ],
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
            "a: $sine($grid('<c3 e3>*16'))\nb: $sine($grid('<g3>*16', { lanes: 2 }))",
        );
        const cycles = findModules(patch, '$cycle');
        expect(cycles.map(({ id }) => id)).toEqual(['$grid-1', '$grid-2']);
        expect(cycles.map(({ params }) => params.lanes)).toEqual([1, 2]);
        expect(cycles[0].params.pattern).toMatchObject({
            __kind: 'StepPattern',
            source: '<c3 e3>*16',
        });
    });

    test('plays its string as the same mini-notation in $cycle does', () => {
        const steps = "<c3 - [c3,e3]'3 <g3 e3>*2?0.5 _>*8";
        const patch = execPatch(
            `a: $sine($grid(\`${steps}\`, { lanes: 2 }))\nb: $sine($\`${steps}\`)`,
        );
        const [fromGrid, cycle] = findModules(patch, '$cycle').map(
            ({ params }) => params.pattern as Record<string, unknown>,
        );
        expect(fromGrid.__kind).toBe('StepPattern');
        expect(cycle.__kind).toBe('ParsedPattern');
        expect(fromGrid.source).toBe(cycle.source);
        expect(fromGrid.ast).toEqual(cycle.ast);
        expect(fromGrid.all_spans).toEqual(cycle.all_spans);
    });

    test('highlights the steps string', () => {
        const source = "a: $sine($grid('<c3 e3>*8'))";
        const [cycle] = findModules(execPatch(source), '$cycle');
        const spans = cycle.params.__argument_spans as Record<
            string,
            { start: number; end: number }
        >;
        expect(source.slice(spans.pattern.start, spans.pattern.end)).toBe(
            "'<c3 e3>*8'",
        );
    });

    test('a kit-mode $grid plays each hit on its own lane', () => {
        const patch = execPatch(
            "const d = $grid('<bd -, ch ch>*16', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.pattern).toMatchObject({ __kind: 'KitPattern' });
    });

    test('a kit-mode $grid plays a lane at its own speed in a <steps>*N of its own', () => {
        expect(() =>
            gridPattern('<bd - - -, - sd>*16, <ch ch ch>*12', 'kit'),
        ).not.toThrow();
        const source = '<bd - - ->*16, <ch ch>*300';
        expect(gridError(source, 'kit')).toBe(
            'play 1 to 256 steps to a cycle, not 300',
        );
        expect(gridError('<bd - - ->*16, ch ch', 'kit')).toMatch(
            /^write the steps as <steps>\*N/,
        );
        expect(gridError('<c3>*16, <e3>*8')).toMatch(
            /^write the steps as <steps>\*N/,
        );
    });

    test('a $grid with a scale plays its steps as degrees of it', () => {
        const patch = execPatch(
            "a: $sine($grid('<0 2 4+>*8', { scale: 'd(dorian)' }))",
        );
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.pattern).toMatchObject({
            __kind: 'ScalePattern',
            pattern: { __kind: 'StepPattern', source: '<0 2 4+>*8' },
            scale: 'd(dorian)',
        });
    });

    test('steps that start with `_` hold the last note into the start', () => {
        const patch = execPatch("a: $sine($grid('<_ e3 - c3>*4'))");
        const [cycle] = findModules(patch, '$cycle');
        const steps = cycle.params.pattern as {
            ast: { Fast: [{ SlowCat: [unknown, number | null][] }] };
            late: [number, number];
            source: string;
        };
        expect(steps.source).toBe('<_ e3 - c3>*4');
        expect(steps.late).toEqual([3, 4]);
        expect(steps.ast.Fast[0].SlowCat.map(([, weight]) => weight)).toEqual([
            2,
            null,
            null,
        ]);
    });

    test('a $grid with a struct samples its steps at each x', () => {
        const patch = execPatch(
            "a: $sine($grid('<0 2 4+>*8', { scale: 'c(minor)', struct: '<x - x x>*4' }))",
        );
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.pattern).toMatchObject({
            __kind: 'StructPattern',
            bool_pattern: { source: '<x - x x>*4' },
            pattern: { __kind: 'ScalePattern', scale: 'c(minor)' },
        });
    });

    test.each(["$grid('')", '$grid()', "$grid('', { mode: 'kit' })"])(
        '%s plays nothing',
        (call) => {
            expect(() => execPatch(`a: $sine(${call})`)).not.toThrow();
        },
    );

    test.each([
        ["$grid('<c3>*16', { mode: 'kit', lanes: 2 })", 'leave out lanes'],
        [
            "$grid('<c3>*16', { lanes: 65 })",
            'lanes is a whole number from 1 to 64',
        ],
        [
            "$grid('<c3>*16', { stepsPerCycle: 8 })",
            "$grid: write the steps per cycle in the steps, as in $grid('<c3 - e3 ->*8')",
        ],
        ["$grid('<c3>*0')", 'play 1 to 256 steps to a cycle, not 0'],
        ["$grid('<c3>*300')", 'play 1 to 256 steps to a cycle, not 300'],
        ["$grid('<c3>*16', { mode: 'drums' })", "mode is 'note' or 'kit'"],
        [
            "$grid('<bd>*16', { mode: 'kit', scale: 'c(major)' })",
            'leave out scale',
        ],
        ["$grid('<0>*16', { scale: 'c3:M7' })", "as in { scale: 'c(minor)' }"],
        ["$grid('<0>*16', { scale: 'c(nope)' })", 'unknown scale'],
        ["$grid('<c3>*16', { scale: 'c(major)' })", "`c3` isn't a degree"],
        [
            "const s = '<c3>*16'\na: $sine($grid(s))",
            'write its steps as a string',
        ],
        ['a: $sine($grid(`<c3 ${"e3"}>*16`))', 'write its steps as a string'],
        ["const s = ''\na: $sine($grid(s))", 'write its steps as a string'],
        [
            "a: $sine($grid(undefined, { mode: 'kit' }))",
            'write its steps as a string',
        ],
        [
            "const g = () => $grid('<c3>*16')\na: $sine(g())\nb: $saw(g())",
            'this call already made a $grid',
        ],
        ["a: $sine($grid('<[c3,e3]>*16'))", 'set `{ lanes: 2 }`'],
        [
            "$grid('<bd>*16', { mode: 'kit', struct: '<x>*4' })",
            'leave out struct',
        ],
        ["$grid('<c3>*16', { struct: '<c3 x>*4' })", "isn't a struct step"],
        ["$grid('<c3>*16', { struct: 'x x' })", "as in '<x - x x>*16'"],
        ["$grid('<_ e3 c3 ->*4')", 'the last step plays nothing'],
        [
            "const s = '<x>*4'\na: $sine($grid('<c3>*16', { struct: s }))",
            'write struct as a string',
        ],
    ])('refuses %s', (call, message) => {
        const source = call.includes(':') ? call : `a: $sine(${call})`;
        expect(() => execPatch(source)).toThrow(message);
    });

    test.each(['c3 e3', '<c3 e3>', '<c3> e3*2', '<c3>*2 e3', '[c3 e3]*16'])(
        'refuses `%s`, which is not shaped `<steps>*N`',
        (source) => {
            const message =
                "write the steps as <steps>*N, N steps to a cycle, as in '<c3 - e3 ->*16'";
            expect(gridError(source)).toBe(message);
            expect(() => execPatch(`a: $sine($grid('${source}'))`)).toThrow(
                message,
            );
        },
    );

    test('refuses a steps-per-cycle count outside 1 to 256', () => {
        expect(gridError(grid('c3', 0))).toBe(
            'play 1 to 256 steps to a cycle, not 0',
        );
        expect(gridError(grid('c3', 300))).toBe(
            'play 1 to 256 steps to a cycle, not 300',
        );
        expect(() => gridPattern(grid('c3', 1), 'note')).not.toThrow();
        expect(() => gridPattern(grid('c3', 256), 'note')).not.toThrow();
    });
});
