import { describe, expect, test } from 'vitest';

import { collectLeafSpans } from '../collectLeafSpans';
import { MiniParseError, parseMini } from '../parser';

function parseError(source: string): MiniParseError {
    try {
        parseMini(source);
    } catch (err) {
        if (err instanceof MiniParseError) return err;
        throw err;
    }
    throw new Error(`expected ${source} not to parse`);
}

function velocityOf(source: string): number | undefined {
    const ast = parseMini(source);
    if (!('Pure' in ast)) throw new Error(`${source} is not a single atom`);
    return ast.Pure.velocity;
}

describe("velocity '", () => {
    test('is part of the atom, beside its value and span', () => {
        expect(parseMini("c'4")).toEqual({
            Pure: {
                node: { Note: { letter: 'c', accidental: null, octave: null } },
                span: { start: 0, end: 1 },
                velocity: 4,
            },
        });
    });

    test('is absent on an unmarked atom', () => {
        expect(parseMini('c')).toEqual({
            Pure: {
                node: { Note: { letter: 'c', accidental: null, octave: null } },
                span: { start: 0, end: 1 },
            },
        });
    });

    test('marks every kind of value atom', () => {
        for (const source of [
            "c3'3",
            "c3:M7'3",
            "d(dorian)'3",
            "440hz'3",
            "2'3",
            "2+'3",
            "x'3",
        ]) {
            expect(velocityOf(source)).toBe(3);
        }
    });

    test('takes any number from 0 to 5, decimals included', () => {
        for (const [source, velocity] of [
            ["c'0", 0],
            ["c'1", 1],
            ["c'2.5", 2.5],
            ["c'3.75", 3.75],
            ["c'.5", 0.5],
            ["c'5", 5],
        ] as const) {
            expect(velocityOf(source)).toBe(velocity);
        }
    });

    test('comes before the modifiers, which then apply to the marked atom', () => {
        expect(Object.keys(parseMini("c'4*2"))).toEqual(['Fast']);
        expect(Object.keys(parseMini("x'2.5?"))).toEqual(['Degrade']);
        expect(Object.keys(parseMini("c'4(3,8)"))).toEqual(['Euclidean']);
    });

    test('marks a [...] or <...> group, wrapping it before its modifiers', () => {
        const fast = parseMini("[c e]'2.5");
        expect(Object.keys(fast)).toEqual(['Velocity']);
        expect('Velocity' in fast && fast.Velocity[1]).toBe(2.5);
        expect(Object.keys(parseMini("<c e>'2.5"))).toEqual(['Velocity']);
        const ratchet = parseMini("[c e]'2.5*2");
        expect('Fast' in ratchet && Object.keys(ratchet.Fast[0])).toEqual([
            'Velocity',
        ]);
    });

    test('nests: an atom inside a marked group keeps its own mark', () => {
        const ast = parseMini("[c'4.5 e]'2.5");
        if (!('Velocity' in ast)) throw new Error('expected a marked group');
        const [group, velocity] = ast.Velocity;
        expect(velocity).toBe(2.5);
        expect(JSON.stringify(group)).toContain('"velocity":4.5');
    });

    test('after a modifier or weight is an error naming where it goes', () => {
        for (const source of ["c*2'4", "c?'4", "c@2'4", "[c e]*2'2.5"]) {
            expect(parseError(source).message).toContain(
                'velocity goes straight after what it marks, before any modifier',
            );
        }
    });

    test('on a rest is an error', () => {
        for (const source of ["~'2.5", "-'2.5"]) {
            expect(parseError(source).message).toContain(
                'a rest has no velocity',
            );
        }
    });

    test('is given once', () => {
        for (const source of ["c'4'2.5", "[c e]'2.5'2"]) {
            expect(parseError(source).message).toContain(
                'velocity is given once',
            );
        }
    });

    test('rejects values outside 0–5 at the number', () => {
        for (const source of ["c'5.5", "c'80", "c'-1"]) {
            const err = parseError(source);
            expect(err.message).toContain('between 0 and 5');
            expect(err.start).toBe(2);
        }
    });

    test('needs a number straight after the quote', () => {
        parseError("c'");
        parseError("c' 80");
        parseError("c '4");
    });

    test('is an error in a number operand', () => {
        for (const source of ["c*<2'2.5 3>", "c/[2 3'0.5]"]) {
            expect(parseError(source).message).toContain(
                "velocity isn't allowed in a number operand",
            );
        }
    });

    test('leaves the highlighted span on the value', () => {
        expect(collectLeafSpans(parseMini("c3'4 e3"))).toEqual([
            [0, 2],
            [5, 7],
        ]);
    });
});
