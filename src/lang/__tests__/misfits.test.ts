import { describe, expect, it } from 'vitest';
import { misfitsIn } from '../misfits';
import { parseShoreline } from '../parser';

/** Each misfit of a text, with the code that it is. */
const misfitsOf = (source: string) =>
    misfitsIn(parseShoreline(source)).map(({ kind, span }) => [
        kind,
        source.slice(span.start, span.end),
    ]);

describe('what cannot play in a call', () => {
    it.each([
        // A module.
        ['a: $saw({ fm: 1 }, { pw: 2 })', 'options', '{ pw: 2 }'],
        ['a: $mi.chorus(1, { mix: 1 }, { rate: 2 })', 'options', '{ rate: 2 }'],
        ['a: $saw(1)(2)', 'call', '(2)'],
        [
            'const osc = $saw\na: osc({ fm: 1 }, { pw: 2 })',
            'options',
            '{ pw: 2 }',
        ],
        // A method of a module, of a name or of what a function gives.
        ['a: $saw(1).lpf({ res: 1 }, { fm: 2 })', 'options', '{ fm: 2 }'],
        ['a: $saw(1).lpf(2)(3)', 'call', '(3)'],
        ['a: $`c e`.lpf({ res: 1 }, { fm: 2 })', 'options', '{ fm: 2 }'],
        ['const x = $saw(1)\na: x.lpf(2)(3)', 'call', '(3)'],
        ['const f = (x) => x.lpf(2)(3)', 'call', '(3)'],
        ['const f = (x) => $saw(x)\na: f(1).lpf(2)(3)', 'call', '(3)'],
    ])('%j has code that cannot play, %s: %j', (source, kind, code) => {
        expect(misfitsOf(source)).toEqual([[kind, code]]);
    });

    it.each([
        // Options that it has once.
        'a: $saw(1, { fm: 1 }).lpf(2, { res: 1 })',
        // A function of the patch's own can take and give anything.
        'const mixed = (a, b) => $sine(a.x, b)\na: mixed({ x: 1 }, { fm: 2 })',
        'function mixed(a, b) { return $sine(a.x, b) }\na: mixed({ x: 1 }, { fm: 2 })',
        'const f = (a) => (b) => $sine(a + b)\na: f(1)(2).gain(1)',
        'const f = (a) => (b) => (c) => $sine(a + b + c)\na: f(1)(2)(3)',
        'const f = (g) => g({ x: 1 }, { y: 2 })(3)',
        'const lib = { mixed: (a, b) => a.x }\na: $sine(lib.mixed({ x: 1 }, { y: 2 }))',
        'class Lib { static mixed(a, b) { return a.x } }\na: $sine(Lib.mixed({ x: 1 }, { y: 2 }))',
        'const lib = 13\na: lib.mixed({ x: 1 }, { y: 2 })',
        // So can one that the text does not have.
        'a: mixed({ x: 1 }, { fm: 2 })(3)',
        'a: lib.mixed({ x: 1 }, { fm: 2 })(3)',
        // And one of JavaScript's.
        'const all = Object.assign({ x: 1 }, { y: 2 })',
        'const all = [{ x: 1 }].concat({ x: 2 }, { x: 3 })',
    ])('%j has nothing that cannot play', (source) => {
        expect(misfitsOf(source)).toEqual([]);
    });
});

describe('what cannot play in a list', () => {
    it.each([
        ['a: $mix([1, , 2])', 'hole', ''],
        ['a: $saw(1, { fm: 1, fm: 2 })', 'twice', 'fm: 2'],
        // So it is in a call of the patch's own function.
        ['const f = (a) => a\na: f({ x: 1, x: 2 })', 'twice', 'x: 2'],
    ])('%j has a %s, %j', (source, kind, code) => {
        expect(misfitsOf(source)).toEqual([[kind, code]]);
    });
});
