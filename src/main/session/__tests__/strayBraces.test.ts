/** Braces of one performer around options of another, where only one of the two is there. */

import { check } from './heldCases';
import { type Edit, endEach } from './undoneSteps';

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
