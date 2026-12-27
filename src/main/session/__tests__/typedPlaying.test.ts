import { type Case, checkUpdates } from './typedCases';

const SAW = "x: $saw('c')";

const CASES: readonly Case[] = [
    [
        'put into options that someone else took entries from',
        "a: $saw('c', { sync: 2, fm: 1 })\nb: $saw('d', { fm: 1 })",
        [
            ['bob', 'sync: 2|, fm: 1|', ''],
            ['fred', "'d', { fm: 1||", ', fm: 2'],
            ['ann', "'c', { ||", 'fm: 3, '],
        ],
        { ann: 'needs bob' },
    ],
    [
        'put into new options, with the line above deleted',
        "y: $noise()\nz: $saw('c')",
        [
            ['fred', "'c'||", ', { fm: 1 }'],
            ['bob', 'fm: 1||', ', sync: 2'],
            ['cy', '|y: $noise()\n|', ''],
        ],
        {
            bob: "y: $noise()\nz: $saw('c', { sync: 2 })",
            fred: "y: $noise()\nz: $saw('c', { fm: 1 })",
            cy: "z: $saw('c')",
        },
    ],
    [
        'put into new options, with the method after them deleted',
        "z: $saw('c').lpf(3)",
        [
            ['fred', "'c'||", ', { fm: 1 }'],
            ['bob', 'fm: 1||', ', sync: 2'],
            ['cy', '|.lpf(3)|', ''],
        ],
        { bob: "z: $saw('c', { sync: 2 }).lpf(3)", cy: "z: $saw('c')" },
    ],
    [
        'put in place of one that someone else deleted',
        "x: $saw('c', { fm: 1, sync: 2 })",
        [
            ['fred', '|fm: 1, |', ''],
            ['bob', '||sync', 'fm: 3, '],
            ['cy', 'sync: |2|', '5'],
        ],
        { bob: 'needs fred', cy: "x: $saw('c', { fm: 1, sync: 5 })" },
    ],
    [
        'deleted with the comma that someone put after it',
        "x: $saw('c', {\n    phase: 2\n})",
        [
            ['ana', 'phase: 2||', ',\n    fm: 11'],
            ['ben', '|phase: 2,|', ''],
        ],
        {
            ana: "x: $saw('c', {\n    phase: 2,\n    fm: 11\n})",
            ben: "x: $saw('c', { })",
        },
    ],
    [
        'deleted from the start of new options',
        SAW,
        [
            ['bob', "'c'||", ', { fm: 1, sync: 2 }'],
            ['fred', '|fm: 1, |', ''],
        ],
        { bob: "x: $saw('c', { sync: 2 })", fred: "x: $saw('c')" },
    ],
    [
        'deleted from new options, up to the brace',
        SAW,
        [
            ['bob', "'c'||", ', { fm: 1, sync: 2 }'],
            ['fred', '{| fm: 1,|', ''],
        ],
        { bob: "x: $saw('c', { sync: 2 })", fred: "x: $saw('c')" },
    ],
    [
        'deleted from options that play, before a new one',
        "x: $saw('c', { gate: 1, pw: 2 })",
        [
            ['bob', 'pw: 2||', ', sync: 1'],
            ['fred', '{| gate: 1, pw: 2,|', ''],
        ],
        {
            bob: "x: $saw('c', { gate: 1, pw: 2, sync: 1 })",
            fred: "x: $saw('c', { })",
        },
    ],
    [
        'put after a comma that is last',
        SAW,
        [
            ['bob', "'c'||", ', { fm: 1, }'],
            ['fred', 'fm: 1, ||', 'sync: 2 '],
        ],
        { bob: "x: $saw('c', { fm: 1, })", fred: "x: $saw('c', { sync: 2 })" },
    ],
    [
        'put twice before the last comma of a line',
        "x: $saw('c', {\n    fm: 1,\n    pw: 2,\n})",
        [
            ['ana', 'fm: 1,||', '\n    fmMode: 3,'],
            ['cy', 'fmMode: 3||', ', gate: 4'],
            ['cy', 'gate: 4||', ', phase: 5'],
        ],
        {
            ana: "x: $saw('c', { fm: 1, fmMode: 3, pw: 2 })",
            cy: "x: $saw('c', { fm: 1, gate: 4, phase: 5, pw: 2 })",
        },
    ],
    [
        'deleted between others that the same one added',
        "x: $saw('c', {\n    fm: 1,\n    pw: 2,\n})",
        [
            ['ben', '    ||fm: 1', 'fmMode: 3,\n    '],
            ['cy', 'pw: 2,||', '\n    gate: 4,'],
            ['cy', 'pw: 2,||', '\n    phase: 5,'],
            ['ben', '|phase: 5,|', ''],
        ],
        {
            ben: "x: $saw('c', { fmMode: 3, fm: 1, pw: 2 })",
            cy: "x: $saw('c', { fm: 1, pw: 2, gate: 4 })",
        },
    ],
    [
        'put in place of one, beside a new one and one that is deleted',
        "a: $saw('c', { fm: 1, pw: 2 })\nz: $noise()",
        [
            ['cy', '||pw', 'fmMode: 11, '],
            ['cy', 'fmMode: 11|, pw: 2|', ''],
            ['ben', '|fm: 1, |fmMode', 'gate: 12, '],
        ],
        {
            cy: "a: $saw('c', { fm: 1, fmMode: 11 })\nz: $noise()",
            ben: "a: $saw('c', { gate: 12, pw: 2 })\nz: $noise()",
        },
    ],
    [
        'deleted after a space that is left of a new one',
        "a: $saw('c', {\n    fm: 1,\n    pw: 2,\n})\nz: $noise()",
        [
            ['ana', 'fm: 1||', ', fmMode: 11'],
            ['ana', 'fm: 1, |fmMode: 11,|', ''],
            ['ana', 'fm: 1, |\n    pw: 2,|', ''],
            ['cy', '{|\n    fm: 1, |\n', ''],
        ],
        {
            ana: "a: $saw('c', {\n    fm: 1,\n})\nz: $noise()",
            cy: "a: $saw('c', {\n    pw: 2,\n})\nz: $noise()",
        },
    ],
    [
        'typed again with a new one before it, and another between them',
        "x: $saw('c2', { gate: 1 })",
        [
            ['ana', '||gate', 'fm: 11, '],
            ['cy', 'fm: 11|, gate: 1|', ''],
            ['cy', '||fm', 'fmMode: 12, gate: 13, '],
            ['ana', '||gate', 'phase: 14, '],
        ],
        {
            ana: "x: $saw('c2', { phase: 14, gate: 1, fm: 11 })",
            cy: "x: $saw('c2', { fmMode: 12, gate: 13 })",
        },
    ],
    [
        'typed again on lines of their own, and another between them',
        "x: $saw('c', {\n    gate: 1,\n    pw: 2,\n})",
        [
            ['ana', '||    gate', '    fm: 11,\n'],
            ['cy', '|    gate: 1,\n|', ''],
            ['cy', '||    fm', '    fmMode: 12,\n    gate: 13,\n'],
            ['ana', '12,\n||', '    phase: 15,\n'],
        ],
        {
            ana: "x: $saw('c', { phase: 15, gate: 1, fm: 11, pw: 2 })",
            cy: "x: $saw('c', { fmMode: 12, gate: 13, pw: 2 })",
        },
    ],
    [
        'changed below a new argument',
        'x: $saw(\n    { fm: 1 },\n)',
        [
            ['ann', '(||', "\n    'c',"],
            ['ben', '|1|', '2'],
        ],
        {
            ann: "x: $saw('c', { fm: 1 })",
            ben: 'x: $saw({ fm: 2 })',
        },
    ],
    [
        'a call in place of one that someone else deleted',
        "a: $saw('c').lpf(800).reverb(1)",
        [
            ['ann', 'reverb|(1)|', ''],
            ['ben', 'reverb||', '(3)'],
        ],
        { ben: 'needs ann' },
    ],
    [
        'the value of a new method, typed again by someone who added to it',
        "a: $saw('c')",
        [
            ['ann', "'c')||", '.reverb(3)'],
            ['ben', 'verb(3)||', '.fold(1)'],
            ['ben', 'verb(|3)|', ''],
            ['ben', 'verb(||', '3)'],
        ],
        {
            ann: "a: $saw('c').reverb(3)",
            ben: "a: $saw('c').fold(1)",
        },
    ],
    [
        'deleted in a module that someone else then deletes',
        "x: $mix([$saw('c'), $sine('e')])",
        [
            ['cy', "|'c'|", ''],
            ['bob', '|$saw(), |', ''],
        ],
        { bob: "x: $mix([$sine('e')])" },
    ],
    [
        'deleted from a list that someone else then deletes',
        "x: $saw('c').lpf([1, 2])",
        [
            ['cy', '|1, |', ''],
            ['bob', '|.lpf([2])|', ''],
        ],
        { bob: "x: $saw('c')" },
    ],
];

checkUpdates('options and methods of a module that plays', CASES);
