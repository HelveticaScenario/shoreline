import type { ResolvedInterpolation } from '@shoreline/lang';
import { expect, test } from 'vitest';
import { spanLocator } from '../components/monaco/interpolationMapping';

/** The literal a patch plays: the `$cycle` argument on its last line. */
const literalOf = (source: string) => {
    const start = source.lastIndexOf('$cycle(') + '$cycle('.length;
    return { end: source.lastIndexOf(')'), start };
};

const A = { end: 17, start: 10 };
const B = { end: 31, start: 28 };

test.each<
    [
        string,
        string,
        string,
        ResolvedInterpolation[],
        [number, number],
        [number, string] | null,
    ]
>([
    [
        'a plain literal maps straight through',
        "$cycle('c e g')",
        'c e g',
        [],
        [2, 3],
        [10, 'e'],
    ],
    [
        'text before a value maps straight through',
        '$cycle(`a ${x} b`)',
        'a XX b',
        [],
        [0, 1],
        [8, 'a'],
    ],
    [
        "text after a value of unknown place is found by the template's text",
        '$cycle(`${n} c e`)',
        'g c e',
        [],
        [2, 3],
        [13, 'c'],
    ],
    [
        'a brace inside a value is part of the value',
        "$cycle(`a ${f('}')} b`)",
        'a XX b',
        [],
        [5, 6],
        [20, 'b'],
    ],
    [
        'a template whose text is not in what it gave has no place',
        '$cycle(`${n} c e`)',
        'g d f',
        [],
        [2, 3],
        null,
    ],
    [
        "a value's text is found in the literal its name holds",
        "const n = 'g'\n$cycle(`${n} c e`)",
        'g c e',
        [
            {
                constLiteralSpan: { end: 13, start: 10 },
                evaluatedLength: 1,
                evaluatedStart: 0,
            },
        ],
        [0, 1],
        [11, 'g'],
    ],
    [
        "a span starting inside a value's text and reaching past it has no place",
        "const n = 'ga'\n$cycle(`${n} c e`)",
        'ga c e',
        [
            {
                constLiteralSpan: { end: 14, start: 10 },
                evaluatedLength: 2,
                evaluatedStart: 0,
            },
        ],
        [1, 4],
        null,
    ],
    [
        'a span starting where a value does takes in the value',
        "const n = 'g'\n$cycle(`${n}4 c`)",
        'g4 c',
        [
            {
                constLiteralSpan: { end: 13, start: 10 },
                evaluatedLength: 1,
                evaluatedStart: 0,
            },
        ],
        [0, 2],
        [22, '${n}4'],
    ],
    [
        'a span ending where a value starts leaves it out',
        '$cycle(`c4${n}`)',
        'c4 e4',
        [],
        [0, 2],
        [8, 'c4'],
    ],
    [
        'a span ending inside a computed value has no place',
        '$cycle(`c4${n}`)',
        'c4 e4',
        [],
        [0, 4],
        null,
    ],
    [
        'text a value repeats is placed by where the run put each value',
        "const a = '0 2 3'\nconst b = '4'\n$cycle(`${a} 2 ${b}`)",
        '0 2 3 2 4',
        [
            { constLiteralSpan: A, evaluatedLength: 5, evaluatedStart: 0 },
            { constLiteralSpan: B, evaluatedLength: 1, evaluatedStart: 8 },
        ],
        [6, 7],
        [45, '2'],
    ],
    [
        'the same text inside the value is placed in its literal',
        "const a = '0 2 3'\nconst b = '4'\n$cycle(`${a} 2 ${b}`)",
        '0 2 3 2 4',
        [
            { constLiteralSpan: A, evaluatedLength: 5, evaluatedStart: 0 },
            { constLiteralSpan: B, evaluatedLength: 1, evaluatedStart: 8 },
        ],
        [2, 3],
        [13, '2'],
    ],
    [
        'a value inside a value is placed in the innermost literal',
        "const a = '0'\nconst b = `${a} 1`\n$cycle(`${b} 2`)",
        '0 1 2',
        [
            {
                constLiteralSpan: { end: 32, start: 24 },
                evaluatedLength: 3,
                evaluatedStart: 0,
                nestedResolutions: [
                    {
                        constLiteralSpan: { end: 13, start: 10 },
                        evaluatedLength: 1,
                        evaluatedStart: 0,
                    },
                ],
            },
        ],
        [0, 1],
        [11, '0'],
    ],
    [
        "text of a value's own template is placed in that template",
        "const a = '0'\nconst b = `${a} 1`\n$cycle(`${b} 2`)",
        '0 1 2',
        [
            {
                constLiteralSpan: { end: 32, start: 24 },
                evaluatedLength: 3,
                evaluatedStart: 0,
                nestedResolutions: [
                    {
                        constLiteralSpan: { end: 13, start: 10 },
                        evaluatedLength: 1,
                        evaluatedStart: 0,
                    },
                ],
            },
        ],
        [2, 3],
        [30, '1'],
    ],
])('%s', (_, source, evaluated, resolutions, [start, end], expected) => {
    const textIn = (span: { end: number; start: number }) =>
        source.slice(span.start, span.end);
    const locate = spanLocator(
        literalOf(source),
        evaluated,
        resolutions,
        textIn,
    );
    const found = locate(start, end);
    expect(found && [found.start, textIn(found)]).toEqual(expected);
});
