import { patternPayload } from '../../patterns';
import { isKind } from './kinds';
import { describe, expect, test } from 'vitest';

import { $, MiniParseError } from '../index';
import type { MiniAST } from '../ast';

function firstPureAtom(ast: MiniAST): MiniAST {
    // Recursively drill into Sequence/FastCat/SlowCat to find the first Pure.
    if ('Pure' in ast) return ast;
    if ('Sequence' in ast) return firstPureAtom(ast.Sequence[0][0]);
    if ('FastCat' in ast) return firstPureAtom(ast.FastCat[0][0]);
    if ('SlowCat' in ast) return firstPureAtom(ast.SlowCat[0][0]);
    if ('Stack' in ast) return firstPureAtom(ast.Stack[0]);
    if ('Fast' in ast) return firstPureAtom(ast.Fast[0]);
    if ('Slow' in ast) return firstPureAtom(ast.Slow[0]);
    if ('Replicate' in ast) return firstPureAtom(ast.Replicate[0]);
    if ('Degrade' in ast) return firstPureAtom(ast.Degrade[0]);
    if ('Euclidean' in ast) return firstPureAtom(ast.Euclidean.pattern);
    if ('RandomChoice' in ast) return firstPureAtom(ast.RandomChoice[0][0]);
    throw new Error('No Pure atom found');
}

describe('$', () => {
    test('returns a ParsedPattern wrapper', () => {
        const r = patternPayload($('0'));
        expect(isKind(r, 'ParsedPattern')).toBe(true);
        expect(r.__kind).toBe('ParsedPattern');
        expect(r.source).toBe('0');
        expect(Array.isArray(r.ast)).toBe(false);
    });

    test('rejects non-string input', () => {
        // @ts-expect-error intentional runtime check
        expect(() => $(42)).toThrow(MiniParseError);
    });

    test('as a template tag, parses the template as it prints', () => {
        // knip reads any `$` tag as a Bun shell command, so the tag is aliased.
        const tag = $;
        const root = 'c4';
        const r = patternPayload(tag`${root} e4 ${7}`);
        expect(r.source).toBe('c4 e4 7');
        expect(r.ast).toEqual(patternPayload($('c4 e4 7')).ast);
        expect(patternPayload(tag`c\te4`).source).toBe('c\te4');
        expect(() => tag`c4 \u e4`).toThrow(MiniParseError);
    });
});

describe('atom kinds', () => {
    test('Number', () => {
        const r = patternPayload($('42'));
        expect(r.ast).toEqual({
            Pure: { node: { Number: 42 }, span: { start: 0, end: 2 } },
        });
    });

    test('negative Number', () => {
        const r = patternPayload($('-1.5'));
        expect(r.ast).toEqual({
            Pure: { node: { Number: -1.5 }, span: { start: 0, end: 4 } },
        });
    });

    test('leading-dot Number', () => {
        const r = patternPayload($('.5'));
        expect(r.ast).toEqual({
            Pure: { node: { Number: 0.5 }, span: { start: 0, end: 2 } },
        });
    });

    test('negative leading-dot Number', () => {
        const r = patternPayload($('-.5'));
        expect(r.ast).toEqual({
            Pure: { node: { Number: -0.5 }, span: { start: 0, end: 3 } },
        });
    });

    test('Hz', () => {
        const r = patternPayload($('440hz'));
        expect(r.ast).toEqual({
            Pure: { node: { Hz: 440 }, span: { start: 0, end: 5 } },
        });
    });

    test('Hz is case-insensitive', () => {
        const r = patternPayload($('880Hz'));
        expect(r.ast).toEqual({
            Pure: { node: { Hz: 880 }, span: { start: 0, end: 5 } },
        });
    });

    test('Note with octave', () => {
        const r = patternPayload($('c4'));
        expect(r.ast).toEqual({
            Pure: {
                node: {
                    Note: { letter: 'c', accidental: null, octave: 4 },
                },
                span: { start: 0, end: 2 },
            },
        });
    });

    test('Note with sharp', () => {
        const r = patternPayload($('d#4'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'd', accidental: '#', octave: 4 } },
                span: { start: 0, end: 3 },
            },
        });
    });

    test('Note with flat', () => {
        const r = patternPayload($('eb4'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'e', accidental: 'b', octave: 4 } },
                span: { start: 0, end: 3 },
            },
        });
    });

    test('Note with s-alias sharp', () => {
        const r = patternPayload($('cs4'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'c', accidental: '#', octave: 4 } },
                span: { start: 0, end: 3 },
            },
        });
    });

    test('Note with flat, no octave', () => {
        const r = patternPayload($('eb'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'e', accidental: 'b', octave: null } },
                span: { start: 0, end: 2 },
            },
        });
    });

    test('Note b-flat, no octave (b-letter / b-accidental collision)', () => {
        const r = patternPayload($('bb'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'b', accidental: 'b', octave: null } },
                span: { start: 0, end: 2 },
            },
        });
    });

    test('Note with f-alias flat, no octave', () => {
        const r = patternPayload($('cf'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'c', accidental: 'b', octave: null } },
                span: { start: 0, end: 2 },
            },
        });
    });

    test('bare note letter b stays a plain note (no accidental)', () => {
        const r = patternPayload($('b'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: {
                node: { Note: { letter: 'b', accidental: null, octave: null } },
                span: { start: 0, end: 1 },
            },
        });
    });

    test('Rest', () => {
        const r = patternPayload($('~'));
        expect(r.ast).toEqual({ Rest: { start: 0, end: 1 } });
    });

    test('Truthy structure marker x', () => {
        const r = patternPayload($('x'));
        expect(r.ast).toEqual({
            Pure: { node: 'Truthy', span: { start: 0, end: 1 } },
        });
    });

    test('Truthy accepts uppercase X', () => {
        const r = patternPayload($('X'));
        expect(r.ast).toEqual({
            Pure: { node: 'Truthy', span: { start: 0, end: 1 } },
        });
    });

    test('x followed by letters or digits is a word', () => {
        expect(firstPureAtom(patternPayload($('x4')).ast)).toMatchObject({
            Pure: { node: { Word: 'x4' } },
        });
        expect(firstPureAtom(patternPayload($('xx')).ast)).toMatchObject({
            Pure: { node: { Word: 'xx' } },
        });
        expect(() => $('x_')).toThrow(MiniParseError);
    });
});

describe('altered atoms `+` / `-`', () => {
    const altered = (src: string) => firstPureAtom(patternPayload($(src)).ast);

    test('each mark is one semitone, + up and - down', () => {
        expect(altered('2+')).toEqual({
            Pure: {
                node: { Altered: { value: 2, semitones: 1 } },
                span: { start: 0, end: 2 },
            },
        });
        expect(altered('4---')).toEqual({
            Pure: {
                node: { Altered: { value: 4, semitones: -3 } },
                span: { start: 0, end: 4 },
            },
        });
        expect(altered('-1++')).toEqual({
            Pure: {
                node: { Altered: { value: -1, semitones: 2 } },
                span: { start: 0, end: 4 },
            },
        });
    });

    test('take modifiers and weights after the marks', () => {
        const r = patternPayload($('2+*2 3-@2'));
        expect(r.ast).toEqual({
            Sequence: [
                [
                    {
                        Fast: [
                            {
                                Pure: {
                                    node: {
                                        Altered: { value: 2, semitones: 1 },
                                    },
                                    span: { start: 0, end: 2 },
                                },
                            },
                            { Pure: { node: 2, span: { start: 3, end: 4 } } },
                        ],
                    },
                    null,
                ],
                [
                    {
                        Pure: {
                            node: { Altered: { value: 3, semitones: -1 } },
                            span: { start: 5, end: 7 },
                        },
                    },
                    2,
                ],
            ],
        });
    });

    test('a spaced `-` is still a rest', () => {
        const r = patternPayload($('2 -'));
        expect(r.ast).toEqual({
            Sequence: [
                [
                    {
                        Pure: {
                            node: { Number: 2 },
                            span: { start: 0, end: 1 },
                        },
                    },
                    null,
                ],
                [{ Rest: { start: 2, end: 3 } }, null],
            ],
        });
    });

    test('marks followed by a number are not marks', () => {
        const r = patternPayload($('2-3'));
        expect('Sequence' in r.ast).toBe(true);
        if ('Sequence' in r.ast) {
            expect(r.ast.Sequence.map(([e]) => e)).toEqual([
                { Pure: { node: { Number: 2 }, span: { start: 0, end: 1 } } },
                { Pure: { node: { Number: -3 }, span: { start: 1, end: 3 } } },
            ]);
        }
    });

    test('mixed marks and marks on notes do not parse', () => {
        expect(() => $('2+-')).toThrow(MiniParseError);
        expect(() => $('c4+')).toThrow(MiniParseError);
    });
});

describe('chords', () => {
    test('a note, a colon and a chord symbol is a Chord atom', () => {
        const r = patternPayload($('eb3:m7^1%'));
        expect(r.ast).toEqual({
            Pure: {
                node: {
                    Chord: {
                        letter: 'e',
                        accidental: 'b',
                        octave: 3,
                        chord: 'm7^1%',
                    },
                },
                span: { start: 0, end: 9 },
            },
        });
    });

    test('the root octave may be left out', () => {
        const atom = firstPureAtom(patternPayload($('c:M7 g')).ast);
        expect(atom).toEqual({
            Pure: {
                node: {
                    Chord: {
                        letter: 'c',
                        accidental: null,
                        octave: null,
                        chord: 'M7',
                    },
                },
                span: { start: 0, end: 4 },
            },
        });
    });

    test('a chord takes modifiers, euclidean included', () => {
        const r = patternPayload($('c3:m(3,8)'));
        if (!('Euclidean' in r.ast)) throw new Error('expected Euclidean');
        const inner = r.ast.Euclidean.pattern;
        if (!('Pure' in inner)) throw new Error('expected Pure');
        expect(inner.Pure.node).toMatchObject({ Chord: { chord: 'm' } });
        expect('Fast' in patternPayload($('c3:M7*2')).ast).toBe(true);
    });

    test('a colon with no symbol is a parse error', () => {
        expect(() => $('c: e')).toThrow(MiniParseError);
    });
});

describe('scales', () => {
    test('a note with a scale in parentheses is a Scale atom', () => {
        const r = patternPayload($('d3( dorian )'));
        expect(r.ast).toEqual({
            Pure: {
                node: {
                    Scale: {
                        letter: 'd',
                        accidental: null,
                        octave: 3,
                        scale: 'dorian',
                    },
                },
                span: { start: 0, end: 12 },
            },
        });
    });

    test('a comma in the parentheses keeps them a euclidean rhythm', () => {
        expect('Euclidean' in patternPayload($('c(3,8)')).ast).toBe(true);
        expect('Euclidean' in patternPayload($('c(<3 5>,8)')).ast).toBe(true);
    });

    test('empty parentheses are a parse error', () => {
        expect(() => $('c( )')).toThrow(MiniParseError);
    });
});

describe('sequences and groupings', () => {
    test('space-separated sequence', () => {
        const r = patternPayload($('0 1 2'));
        expect('Sequence' in r.ast).toBe(true);
        if ('Sequence' in r.ast) {
            expect(r.ast.Sequence.length).toBe(3);
            for (const [, weight] of r.ast.Sequence) {
                expect(weight).toBeNull();
            }
        }
    });

    test('fast subsequence [...]', () => {
        const r = patternPayload($('[0 1]'));
        expect('FastCat' in r.ast).toBe(true);
    });

    test('slow subsequence <...>', () => {
        const r = patternPayload($('<0 1 2>'));
        expect('SlowCat' in r.ast).toBe(true);
    });

    test('stack via comma', () => {
        const r = patternPayload($('0 1, 2 3'));
        expect('Stack' in r.ast).toBe(true);
        if ('Stack' in r.ast) {
            expect(r.ast.Stack.length).toBe(2);
        }
    });

    test('nested stack inside subsequence', () => {
        const r = patternPayload($('[0 1, 2 3]'));
        expect('FastCat' in r.ast).toBe(true);
    });
});

describe('modifiers', () => {
    test('fast *n with integer', () => {
        const r = patternPayload($('0*4'));
        expect('Fast' in r.ast).toBe(true);
    });

    test('slow /n', () => {
        const r = patternPayload($('0/2'));
        expect('Slow' in r.ast).toBe(true);
    });

    test('replicate !n', () => {
        const r = patternPayload($('0!3'));
        expect('Replicate' in r.ast).toBe(true);
        if ('Replicate' in r.ast) {
            expect(r.ast.Replicate[1]).toBe(3);
        }
    });

    test('replicate ! defaults to 2', () => {
        const r = patternPayload($('0!'));
        if ('Replicate' in r.ast) {
            expect(r.ast.Replicate[1]).toBe(2);
        } else {
            expect.fail('expected Replicate');
        }
    });

    test('replicate !! accumulates to 3 (one flat Replicate, not nested)', () => {
        // Tidal `pRepeat = 1 + sum es` / krill: `0!!` is 3 copies, not 4.
        const r = patternPayload($('0!!'));
        if (!('Replicate' in r.ast)) return expect.fail('expected Replicate');
        expect(r.ast.Replicate[1]).toBe(3);
        expect('Replicate' in r.ast.Replicate[0]).toBe(false);
    });

    test('replicate `! !` with spaces also accumulates to 3', () => {
        const r = patternPayload($('0 ! !'));
        if (!('Replicate' in r.ast)) return expect.fail('expected Replicate');
        expect(r.ast.Replicate[1]).toBe(3);
    });

    test('replicate !2!3 accumulates to 4', () => {
        const r = patternPayload($('0!2!3'));
        if (!('Replicate' in r.ast)) return expect.fail('expected Replicate');
        expect(r.ast.Replicate[1]).toBe(4);
    });

    test('degrade ? with probability', () => {
        const r = patternPayload($('0?0.3'));
        expect('Degrade' in r.ast).toBe(true);
        if ('Degrade' in r.ast) {
            expect(r.ast.Degrade[1]).toBeCloseTo(0.3);
        }
    });

    test('degrade ? default probability (null)', () => {
        const r = patternPayload($('0?'));
        if ('Degrade' in r.ast) {
            expect(r.ast.Degrade[1]).toBeNull();
        } else {
            expect.fail('expected Degrade');
        }
    });

    test('euclidean (k,n)', () => {
        const r = patternPayload($('0(3,8)'));
        expect('Euclidean' in r.ast).toBe(true);
        if ('Euclidean' in r.ast) {
            expect(r.ast.Euclidean.rotation).toBeNull();
        }
    });

    test('euclidean with rotation', () => {
        const r = patternPayload($('0(3,8,2)'));
        expect('Euclidean' in r.ast).toBe(true);
        if ('Euclidean' in r.ast) {
            expect(r.ast.Euclidean.rotation).not.toBeNull();
        }
    });

    test('fast factor as subsequence c*[1 2]', () => {
        const r = patternPayload($('c*[1 2]'));
        if (!('Fast' in r.ast)) return expect.fail('expected Fast');
        const [, factor] = r.ast.Fast;
        expect('FastCat' in factor).toBe(true);
    });

    test('weight @n as positional metadata', () => {
        const r = patternPayload($('0@3 1'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        const entries = r.ast.Sequence;
        expect(entries.length).toBe(2);
        expect(entries[0][1]).toBeCloseTo(3);
        expect(entries[1][1]).toBeNull();
    });

    test('bare `@` defaults weight to 2', () => {
        // Matches Tidal `pElongate = 1 + sum` / krill, and `_` elongation.
        const r = patternPayload($('0@'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        expect(r.ast.Sequence).toHaveLength(1);
        expect(r.ast.Sequence[0][1]).toBe(2);
    });
});

// Whitespace is accepted between an element and its modifier sigils, and
// between a mandatory-operand sigil (`*`, `/`, and `@`) and its operand —
// e.g. `<...> / 4` is a Slow modifier. The optional-operand sigils `!` and
// `?` bind their number only when adjacent (see the adjacency tests below),
// so a whitespace-separated number stays a sequence event, matching
// Tidal/krill and the Rust descent parser.
describe('whitespace around modifiers', () => {
    test('space before and after the slow sigil attaches to preceding element', () => {
        for (const src of ['0/2', '0 /2', '0/ 2', '0 / 2']) {
            const r = patternPayload($(src));
            if (!('Slow' in r.ast))
                return expect.fail(`expected Slow for "${src}"`);
            expect(r.ast.Slow[1]).toEqual({
                Pure: { node: 2, span: expect.anything() },
            });
        }
    });

    test('slow modifier applies to a slowcat group with surrounding spaces', () => {
        const r = patternPayload($('<1 -1> / 4'));
        if (!('Slow' in r.ast)) return expect.fail('expected Slow');
        expect('SlowCat' in r.ast.Slow[0]).toBe(true);
        expect(r.ast.Slow[1]).toEqual({
            Pure: { node: 4, span: expect.anything() },
        });
    });

    test('fast *n tolerates whitespace', () => {
        for (const src of ['0 *4', '0* 4', '0 * 4']) {
            expect('Fast' in patternPayload($(src)).ast).toBe(true);
        }
    });

    test('weight @n tolerates whitespace', () => {
        const r = patternPayload($('0 @ 3 1'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        expect(r.ast.Sequence[0][1]).toBeCloseTo(3);
        expect(r.ast.Sequence[1][1]).toBeNull();
    });

    test('replicate / degrade / euclidean tolerate whitespace before the sigil', () => {
        expect('Replicate' in patternPayload($('0 !3')).ast).toBe(true);
        expect('Degrade' in patternPayload($('0 ?0.3')).ast).toBe(true);
        expect('Euclidean' in patternPayload($('0 (3,8)')).ast).toBe(true);
    });

    test('degrade binds its probability only when adjacent', () => {
        // `1? 2`: the 2 is a sequence event, not the degrade probability —
        // matching Tidal/krill and the Rust descent parser.
        const r = patternPayload($('1? 2'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        expect(r.ast.Sequence).toHaveLength(2);
        const [first, second] = r.ast.Sequence;
        if (!('Degrade' in first[0])) return expect.fail('expected Degrade');
        expect(first[0].Degrade[1]).toBeNull();
        expect(firstPureAtom(second[0])).toEqual({
            Pure: { node: { Number: 2 }, span: { start: 3, end: 4 } },
        });
    });

    test('replicate binds its count only when adjacent', () => {
        // `1! 2`: two copies of 1 followed by the event 2 ("1 1 2").
        const r = patternPayload($('1! 2'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        expect(r.ast.Sequence).toHaveLength(2);
        const [first, second] = r.ast.Sequence;
        if (!('Replicate' in first[0]))
            return expect.fail('expected Replicate');
        expect(first[0].Replicate[1]).toBe(2);
        expect(firstPureAtom(second[0])).toEqual({
            Pure: { node: { Number: 2 }, span: { start: 3, end: 4 } },
        });
    });

    test('a slowcat group divided by 4', () => {
        const src =
            '<[[1,-1,-4]@7 [[1,-1,-4] [1,-3,-4]@3]] [[1,-3,-4]@7 [[1,-3,-4] [1,-1,-4]@3]]> / 4';
        const r = patternPayload($(src));
        if (!('Slow' in r.ast)) return expect.fail('expected top-level Slow');
        expect('SlowCat' in r.ast.Slow[0]).toBe(true);
    });
});

describe('modifiers inside operand subsequences', () => {
    test('replicate !n inside a euclidean pulses subsequence', () => {
        const r = patternPayload($('0(<16!2 12>,8)'));
        if (!('Euclidean' in r.ast)) return expect.fail('expected Euclidean');
        const pulses = r.ast.Euclidean.pulses;
        if (!('SlowCat' in pulses))
            return expect.fail('expected SlowCat pulses');
        const first = pulses.SlowCat[0][0];
        expect('Replicate' in first).toBe(true);
        if ('Replicate' in first) {
            expect(first.Replicate[1]).toBe(2);
        }
    });

    test('full reported pattern parses', () => {
        expect(() => $('0(<16!2 12>,[16 <8 12> 16])')).not.toThrow();
    });
});

describe('random choice', () => {
    test('|-separated choices collapse into RandomChoice', () => {
        const r = patternPayload($('0|1|2'));
        expect('RandomChoice' in r.ast).toBe(true);
        if ('RandomChoice' in r.ast) {
            expect(r.ast.RandomChoice[0].length).toBe(3);
            expect(r.ast.RandomChoice[1]).toBe(0); // first seed
        }
    });

    test('rest allowed inside choice', () => {
        const r = patternPayload($('0|~'));
        if (!('RandomChoice' in r.ast))
            return expect.fail('expected RandomChoice');
        expect('Rest' in r.ast.RandomChoice[0][1]).toBe(true);
    });

    test('| chooses between whole bracketed subsequences', () => {
        // `|` alternates whole subsequences; it does not bind to a single
        // neighbouring atom. `[0,0,0]` / `[0,-7,0]` are comma-chords.
        const r = patternPayload($('[0,0,0] | [0,-7,0]'));
        if (!('RandomChoice' in r.ast))
            return expect.fail('expected RandomChoice');
        const [choices] = r.ast.RandomChoice;
        expect(choices.length).toBe(2);
        for (const c of choices) {
            if (!('FastCat' in c))
                return expect.fail('each choice should be a FastCat');
            expect('Stack' in c.FastCat[0][0]).toBe(true);
        }
    });

    test('| chooses between whole space-separated sequences', () => {
        const r = patternPayload($('0 1 | 2 3'));
        if (!('RandomChoice' in r.ast))
            return expect.fail('expected RandomChoice');
        const [choices] = r.ast.RandomChoice;
        expect(choices.length).toBe(2);
        expect('Sequence' in choices[0]).toBe(true);
        expect('Sequence' in choices[1]).toBe(true);
    });

    test('seeds are assigned depth-first, left-to-right', () => {
        // `[0|1]` is parsed before `2?`, so the choice gets seed 0 and the
        // degrade gets seed 1.
        const r = patternPayload($('[0|1] 2?'));
        if (!('Sequence' in r.ast)) return expect.fail('expected Sequence');
        const [first, second] = r.ast.Sequence;
        if (!('FastCat' in first[0]))
            return expect.fail('first element should be FastCat');
        const inner = first[0].FastCat[0][0];
        if (!('RandomChoice' in inner))
            return expect.fail('FastCat should wrap a RandomChoice');
        expect(inner.RandomChoice[1]).toBe(0);
        if (!('Degrade' in second[0]))
            return expect.fail('second element should be Degrade');
        expect(second[0].Degrade[2]).toBe(1);
    });
});

describe('leaf spans', () => {
    test('"c*[1 2]" collects c, 1, 2 spans', () => {
        const r = patternPayload($('c*[1 2]'));
        expect(r.all_spans).toContainEqual([0, 1]);
        expect(r.all_spans).toContainEqual([3, 4]);
        expect(r.all_spans).toContainEqual([5, 6]);
        expect(r.all_spans.length).toBe(3);
    });

    test('"0 1 2" collects three spans', () => {
        const r = patternPayload($('0 1 2'));
        expect(r.all_spans.length).toBe(3);
        expect(r.all_spans).toContainEqual([0, 1]);
        expect(r.all_spans).toContainEqual([2, 3]);
        expect(r.all_spans).toContainEqual([4, 5]);
    });

    test('"~ 0 ~ 1" collects four spans including rests', () => {
        const r = patternPayload($('~ 0 ~ 1'));
        expect(r.all_spans.length).toBe(4);
    });
});

describe('negative cases (dropped atom kinds)', () => {
    test('a letter then letters and digits is a word', () => {
        expect(firstPureAtom(patternPayload($('m60')).ast)).toMatchObject({
            Pure: { node: { Word: 'm60' } },
        });
        expect(firstPureAtom(patternPayload($('bd')).ast)).toMatchObject({
            Pure: { node: { Word: 'bd' } },
        });
        expect(firstPureAtom(patternPayload($('cba')).ast)).toMatchObject({
            Pure: { node: { Word: 'cba' } },
        });
    });

    test('module reference is a parse error', () => {
        expect(() => $('module(osc1:out:0)')).toThrow(MiniParseError);
    });

    test('a number running into a letter is a parse error', () => {
        expect(() => $('2v')).toThrow(MiniParseError);
        expect(() => $('2bd')).toThrow(MiniParseError);
    });
});

describe('whitespace and edge cases', () => {
    test('leading/trailing whitespace is tolerated', () => {
        const r = patternPayload($('  0 1  '));
        expect('Sequence' in r.ast).toBe(true);
    });

    test('empty source is rejected', () => {
        expect(() => $('')).toThrow(MiniParseError);
    });

    test('whitespace-only source is rejected', () => {
        expect(() => $('   ')).toThrow(MiniParseError);
    });

    test('unclosed bracket is rejected', () => {
        expect(() => $('[0 1')).toThrow(MiniParseError);
    });

    test('unknown operator is rejected', () => {
        expect(() => $('0 & 1')).toThrow(MiniParseError);
    });
});

describe('rest alternatives', () => {
    test('`-` parses as a rest', () => {
        const r = patternPayload($('-'));
        expect(r.ast).toEqual({ Rest: { start: 0, end: 1 } });
    });

    test('`-` and `~` rests interchangeable inside a sequence', () => {
        const r1 = patternPayload($('c4 - e4'));
        const r2 = patternPayload($('c4 ~ e4'));
        expect('Sequence' in r1.ast).toBe(true);
        expect('Sequence' in r2.ast).toBe(true);
        if ('Sequence' in r1.ast && 'Sequence' in r2.ast) {
            expect('Rest' in r1.ast.Sequence[1][0]).toBe(true);
            expect('Rest' in r2.ast.Sequence[1][0]).toBe(true);
        }
    });

    test('`-` followed by digit is a negative number, not a rest', () => {
        const r = patternPayload($('-1'));
        const atom = firstPureAtom(r.ast);
        expect(atom).toEqual({
            Pure: { node: { Number: -1 }, span: { start: 0, end: 2 } },
        });
    });
});

describe('elongation `_`', () => {
    test('`_` extends preceding step weight by 1 (equivalent to @n)', () => {
        const elongated = patternPayload($('0 _ _'));
        const weighted = patternPayload($('0@3'));
        // Both should yield the same effective duration via different shapes.
        // Cheap structural check: elongated is a Sequence whose first entry
        // carries weight 3.
        expect('Sequence' in elongated.ast).toBe(true);
        if ('Sequence' in elongated.ast) {
            expect(elongated.ast.Sequence.length).toBe(1);
            expect(elongated.ast.Sequence[0][1]).toBe(3);
        }
        expect('Sequence' in weighted.ast || 'Pure' in weighted.ast).toBe(true);
    });

    test('multiple `_` after a step', () => {
        const r = patternPayload($('c4 _ _ _'));
        expect('Sequence' in r.ast).toBe(true);
        if ('Sequence' in r.ast) {
            expect(r.ast.Sequence[0][1]).toBe(4);
        }
    });
});

describe('polymeter `{...}`', () => {
    test('basic polymeter wraps children in Polymeter node', () => {
        const r = patternPayload($('{c4 e4, g4 b4 d5}'));
        expect('Polymeter' in r.ast).toBe(true);
        if ('Polymeter' in r.ast) {
            expect(r.ast.Polymeter.children.length).toBe(2);
            expect(r.ast.Polymeter.steps_per_cycle).toBe(null);
        }
    });

    test('polymeter with explicit step count `%n`', () => {
        const r = patternPayload($('{c4 e4 g4}%4'));
        expect('Polymeter' in r.ast).toBe(true);
        if ('Polymeter' in r.ast) {
            expect(r.ast.Polymeter.steps_per_cycle).not.toBe(null);
        }
    });
});

describe('feet `.`', () => {
    test('feet split sequence elements at `.` boundaries', () => {
        // `.` alignment is mainly meaningful inside polymeter children, but
        // parser should accept it without error.
        const r = patternPayload($('{c4 . e4 g4, f4 a4 . b4}'));
        expect('Polymeter' in r.ast).toBe(true);
    });

    test('bare feet wrap dot-separated sub-sequences in a Sequence node', () => {
        // Pins the AST shape convert.rs lowers identically to a fastcat — a
        // future FastCat-vs-Sequence change here would silently mis-render
        // feet (the Rust descent parser cannot parse `.`, so the parity gate
        // does not cover this construct).
        const r = patternPayload($('0 1 . 2 3'));
        expect('Sequence' in r.ast).toBe(true);
        if ('Sequence' in r.ast) {
            expect(r.ast.Sequence).toHaveLength(2);
            expect(r.ast.Sequence.every(([, weight]) => weight === null)).toBe(
                true,
            );
        }
    });
});

// Top-level `,` (stack) and `|` (choice) are mutually exclusive, with feet
// (`.`) living inside each operand — matching Tidal stackTail/chooseTail and
// krill. `<...>`/`{...}` are comma-only voices.
describe('separator model (Tidal/krill parity)', () => {
    test('`|` binds looser than feet: `0 | 1 . 2` is choose(0, feet(1,2))', () => {
        const r = patternPayload($('0 | 1 . 2'));
        if (!('RandomChoice' in r.ast))
            return expect.fail('expected RandomChoice');
        const [choices] = r.ast.RandomChoice;
        expect(choices.length).toBe(2);
        // The second choice is the feet sub-sequence `1 . 2`, not a bare atom.
        if (!('Sequence' in choices[1]))
            return expect.fail('second choice should be a feet Sequence');
        expect(choices[1].Sequence).toHaveLength(2);
    });

    test('mixing `,` and `|` at the top level is a parse error', () => {
        expect(() => $('0 , 1 | 2')).toThrow(MiniParseError);
    });

    test('`|` inside `<...>` is a parse error (comma-only voices)', () => {
        expect(() => $('<0 | 1>')).toThrow(MiniParseError);
    });
});
