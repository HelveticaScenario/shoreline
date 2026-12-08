import { describe, expect, test } from 'vitest';

import { MiniParseError, parseMini } from '../parser';
import { collectLeafSpans } from '../collectLeafSpans';

function parseError(source: string): MiniParseError {
    try {
        parseMini(source);
    } catch (err) {
        if (err instanceof MiniParseError) return err;
        throw err;
    }
    throw new Error(`expected ${source} not to parse`);
}

describe("velocity '", () => {
    test('wraps the element it follows', () => {
        expect(parseMini("c'80")).toEqual({
            Velocity: [
                {
                    Pure: {
                        node: {
                            Note: {
                                letter: 'c',
                                accidental: null,
                                octave: null,
                            },
                        },
                        span: { start: 0, end: 1 },
                    },
                },
                80,
            ],
        });
    });

    test('marks groups, and nests inside an outer mark', () => {
        const ast = parseMini("[c3'90 e3]'50");
        expect('Velocity' in ast && ast.Velocity[1]).toBe(50);
        expect(JSON.stringify(ast)).toContain('"Velocity":[{"Pure"');
    });

    test('sits in the modifier chain in the order written', () => {
        expect(Object.keys(parseMini("c'80*2"))).toEqual(['Fast']);
        expect(Object.keys(parseMini("c*2'80"))).toEqual(['Velocity']);
        expect(Object.keys(parseMini("x'50?"))).toEqual(['Degrade']);
    });

    test('takes decimals and the ends of the range', () => {
        for (const source of ["c'0", "c'37", "c'100", "c'62.5", "c'.5"]) {
            expect(() => parseMini(source)).not.toThrow();
        }
    });

    test('rejects values outside 0–100 at the number', () => {
        for (const source of ["c'101", "c'-5"]) {
            const err = parseError(source);
            expect(err.message).toContain('between 0 and 100');
            expect(err.start).toBe(2);
        }
    });

    test('needs a number straight after the quote', () => {
        parseError("c'");
        parseError("c' 80");
        parseError("c '80");
    });

    test('is an error in a number operand', () => {
        for (const source of ["c*<2'50 3>", "c/[2 3'10]"]) {
            expect(parseError(source).message).toContain(
                "velocity isn't allowed in a number operand",
            );
        }
    });

    test('leaves the highlighted span on the atom', () => {
        expect(collectLeafSpans(parseMini("c3'80 e3"))).toEqual([
            [0, 2],
            [6, 8],
        ]);
    });
});
