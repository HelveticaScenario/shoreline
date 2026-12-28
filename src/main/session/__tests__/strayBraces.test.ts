/** Braces and commas of one performer beside options of another, where one is missing or stray. */

import { check } from './heldCases';
import { ANN_UNDOES, type Edit, endEach } from './undoneSteps';

endEach();

const TWO: readonly Edit[] = [
    ['ann', "'c'||", ', { gate: 1 }'],
    ['ben', 'gate: 1||', ', pw: 2'],
];

check('one brace deleted around options of someone else', [
    [
        'leaves their update as it was, with the option after it',
        "x: $saw('c')",
        [...TWO, ['ann', "'c', |{ gate: 1, |", '']],
        { ann: null, ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'leaves their update as it was, with nothing else',
        "x: $saw('c')",
        [...TWO, ['ann', 'pw: 2| }|', '']],
        { ann: null, ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'is no more once it is typed again',
        "x: $saw('c')",
        [...TWO, ['ann', 'pw: 2| }|', ''], ['ann', 'pw: 2||', ' }']],
        { ann: "x: $saw('c', { gate: 1 })", ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'leaves their update as it was, in two modules at once',
        "x: $saw('c')\ny: $sine('d')",
        [
            ...TWO,
            ['ann', "'d'||", ', { fm: 1 }'],
            ['ben', 'fm: 1||', ', sync: 2'],
            ['ann', 'pw: 2| }|', ''],
            ['ann', 'sync: 2| }|', ''],
        ],
        {
            ann: null,
            ben: "x: $saw('c', { pw: 2 })\ny: $sine('d', { sync: 2 })",
        },
    ],
    [
        'leaves their update as it was, after a comment',
        "x: $saw('c')",
        [
            ['ann', "'c'||", ', {\n  gate: 1,\n}'],
            ['ben', 'gate: 1,||', '\n  pw: 2, // two'],
            ['ann', '// two\n|}|', ''],
        ],
        { ann: null, ben: "x: $saw('c', { pw: 2, // two\n})" },
    ],
]);

const BENS: Edit = ['ben', "'c'||", ', { gate: 1 }'];
const ONLY_BENS = {
    ann: null,
    annNeeds: [],
    ben: "x: $saw('c', { gate: 1 })",
};

check('one brace deleted of those that someone else typed', [
    [
        'leaves their update as it was, where it is the last one',
        "x: $saw('c')",
        [BENS, ['ann', 'gate: 1| }|', '']],
        ONLY_BENS,
    ],
    [
        'leaves their update as it was, where it is the first one',
        "x: $saw('c')",
        [BENS, ['ann', '|{ |gate', '']],
        ONLY_BENS,
    ],
    [
        'leaves both as they were once that is undone',
        "x: $saw('c')",
        [BENS, ['ann', 'gate: 1| }|', ''], ANN_UNDOES],
        {
            ann: "x: $saw('c')",
            ben: "x: $saw('c', { gate: 1 })",
            holds: { 'track:x::saw.gate': 'ben' },
        },
    ],
    [
        'leaves both as they were once it is typed again',
        "x: $saw('c')",
        [BENS, ['ann', 'gate: 1| }|', ''], ['ann', 'gate: 1||', ' }']],
        {
            ann: "x: $saw('c')",
            ben: "x: $saw('c', { gate: 1 })",
            holds: { 'track:x::saw.gate': 'ben' },
        },
    ],
]);

check('the comma before options of two performers', [
    [
        'is only in the update of whoever deleted it',
        "x: $saw('c')",
        [...TWO, ['ann', "'c'|,| {", '']],
        { ann: null, annNeeds: [], ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'is only in the update of whoever doubled it',
        "x: $saw('c')",
        [...TWO, ['ann', "'c',|| {", ',']],
        { ann: null, annNeeds: [], ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'leaves whoever typed the braces theirs where someone else deleted it',
        "x: $saw('c')",
        [...TWO, ['ben', "'c'|,| {", '']],
        { ann: "x: $saw('c', { gate: 1 })", ben: null },
    ],
    [
        'leaves both as they were once it is typed again',
        "x: $saw('c')",
        [...TWO, ['ann', "'c'|,| {", ''], ['ann', "'c'||", ',']],
        {
            ann: "x: $saw('c', { gate: 1 })",
            ben: "x: $saw('c', { pw: 2 })",
            holds: { 'track:x::saw.gate': 'ann', 'track:x::saw.pw': 'ben' },
        },
    ],
]);

check('a stray comma that plays', [
    ...['gate: 1||', 'gate: 1,||'].map(
        (at) =>
            [
                `leaves the option after it one that can play, typed at ${at}`,
                "x: $saw('c', { gate: 1 })",
                [
                    ['ben', 'gate: 1||', ', pw: 2'],
                    ['ann', at, ','],
                    ['ann', 'plays'],
                ],
                {
                    ann: "x: $saw('c', { gate: 1, })",
                    ben: "x: $saw('c', { gate: 1, pw: 2 })",
                },
            ] as const,
    ),
    [
        'is in the update of whoever typed it beside code that plays',
        "x: $saw('c', { gate: 1, pw: 2 })",
        [['ann', 'gate: 1,||', ',']],
        {
            ann: null,
            annNeeds: [],
            ben: "x: $saw('c', { gate: 1, pw: 2 })",
        },
    ],
]);

check('a brace that someone else typed alone', [
    [
        'is not in an update with an argument after it',
        'x: $cycle([1])',
        [
            ['ann', '1||', ', {'],
            ['ben', '{||', ', 2'],
        ],
        { ann: null, ben: 'x: $cycle([1, 2])' },
    ],
    [
        'is not in an update with a method before it',
        'x: $noise()',
        [
            ['ann', '$noise()||', ' }'],
            ['ben', '$noise()||', '.gain(3)'],
        ],
        { ann: null, ben: 'x: $noise().gain(3)' },
    ],
    [
        'is not in an update with a new track before it',
        'x: $noise()',
        [
            ['ben', '$noise()||', "\ny: $saw('c')"],
            ['ann', "$saw('c')||", '\n}'],
        ],
        { ann: null, ben: "x: $noise()\ny: $saw('c')" },
    ],
]);
