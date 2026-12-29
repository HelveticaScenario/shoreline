import { type Case, checkUpdates } from './typedCases';

const CASES: readonly Case[] = [
    [
        'with a brace too many',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ' }'],
        ],
        { bob: "x: $saw('c', { fm: 1 })", fred: 'refused' },
    ],
    [
        'with a brace too many between two',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['cy', 'fm: 1||', ', sync: 2'],
            ['fred', 'fm: 1||', ' }'],
        ],
        {
            bob: "x: $saw('c', { fm: 1 })",
            cy: "x: $saw('c', { sync: 2 })",
            fred: 'refused',
        },
    ],
    [
        'with a comment after the brace',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { // tone\n    fm: 1,\n}'],
            ['fred', 'fm: 1,||', '\n    sync: 2,'],
        ],
        {
            bob: "x: $saw('c', { // tone\n    fm: 1,\n})",
            fred: "x: $saw('c', {\n    sync: 2,\n})",
        },
    ],
    [
        'with a comment above the entries',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', {\n    // tone\n    fm: 1,\n}'],
            ['fred', 'fm: 1,||', '\n    sync: 2,'],
        ],
        {
            bob: "x: $saw('c', {\n    // tone\n    fm: 1,\n})",
            fred: "x: $saw('c', {\n    sync: 2,\n})",
        },
    ],
    [
        'with a comment after them',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', '}||', ' /* hi */'],
        ],
        {
            bob: "x: $saw('c', { fm: 1 } /* hi */)",
            fred: "x: $saw('c', { sync: 2 })",
        },
    ],
    [
        'with a line comment after them',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', {\n    fm: 1,\n}'],
            ['fred', 'fm: 1,||', '\n    sync: 2,'],
            ['bob', '}||', ' // end\n'],
        ],
        {
            bob: "x: $saw('c', {\n    fm: 1,\n} // end\n)",
            fred: "x: $saw('c', {\n    sync: 2,\n})",
        },
    ],
    [
        'before an entry that is not finished',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', 'sync: 2||', ', pw:'],
        ],
        { bob: 'refused', fred: "x: $saw('c', { sync: 2 })" },
    ],
    [
        'before a module that nobody closed yet',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', 'sync: 2||', ', pw: $sine('],
        ],
        { bob: 'refused', fred: "x: $saw('c', { sync: 2 })" },
    ],
    [
        'after an entry that is not finished',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', '{||', ' pw:'],
        ],
        { bob: 'refused', fred: "x: $saw('c', { sync: 2 })" },
    ],
    [
        'after a new argument',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', ',|| {', ' 5,'],
        ],
        { bob: "x: $saw('c', 5, { fm: 1 })", fred: 'needs bob' },
    ],
    [
        'before a new argument',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', '{||', ' sync: 2,'],
            ['bob', '}||', ', 5'],
        ],
        {
            bob: "x: $saw('c', { fm: 1 }, 5)",
            fred: "x: $saw('c', { sync: 2, })",
        },
    ],
    [
        'that are closed later',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 '],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', 'sync: 2 ||', '}'],
        ],
        { bob: "x: $saw('c', { fm: 1 })", fred: "x: $saw('c', { sync: 2 })" },
    ],
    [
        'with an entry that someone else finishes',
        "x: $saw('c')",
        [
            ['bob', "'c'||", ', { fm: 1 }'],
            ['fred', 'fm: 1||', ', sync: 2'],
            ['bob', 'sync: 2||', ', pw:'],
            ['fred', 'pw:||', ' 7'],
        ],
        {
            bob: "x: $saw('c', { fm: 1 })",
            fred: "x: $saw('c', { sync: 2, pw: 7 })",
        },
    ],
    [
        'with a name bound in one, which another uses',
        "x: $saw('c2')",
        [
            ['bob', "'c2'||", ", { fm: lfo := $sine('1hz') }"],
            ['fred', "hz')||", ', phaseOffset: lfo.amp(2)'],
        ],
        {
            bob: "x: $saw('c2', { fm: lfo := $sine('1hz') })",
            fred: 'needs bob',
        },
    ],
    [
        'of `$cGroup`',
        "const g = $cGroup('A')",
        [
            ['bob', "'A'||", ', { collapsed: true }'],
            ['fred', 'collapsed: true||', ', group: h'],
        ],
        {
            bob: "const g = $cGroup('A', { collapsed: true })",
            fred: "const g = $cGroup('A', { group: h })",
        },
    ],
    [
        'with stray braces around the ones that they have',
        "x: $saw('c')",
        [
            ['ann', "'c'||", ', { fm: 1 }'],
            ['ben', '{ ||fm', '{ '],
            ['ben', '1 }||', ' }'],
        ],
        {
            ann: "x: $saw('c', { fm: 1 })",
        },
    ],
    [
        'that go on after a brace of someone else',
        "x: $saw('c')",
        [
            ['ann', "'c'||", ', { fm: 1'],
            ['ben', 'fm: 1||', ' }'],
            ['ann', '1 }||', ', sync: 2 }'],
        ],
        {
            ann: "x: $saw('c', { fm: 1, sync: 2 })",
        },
    ],
    [
        'that someone makes of old ones',
        'const f = (...o) => $saw(o[0].a)\nx: f({ a: 1 })',
        [
            ['ben', '{ ||a', 'b: 2 }, { '],
            ['cy', 'a: 1||', ', c: 3'],
        ],
        {
            ben: 'const f = (...o) => $saw(o[0].a)\nx: f({ b: 2 }, { a: 1 })',
            cy: 'const f = (...o) => $saw(o[0].a)\nx: f({ a: 1, c: 3 })',
        },
    ],
    [
        'where someone else took out the old ones',
        "a: $saw('c2', { fm: 1 })",
        [
            ['ann', "'c2'|, { fm: 1 }|", ''],
            ['ben', "'c2'||", ', { sync: 3 }'],
        ],
        {
            ann: "a: $saw('c2')",
            ben: 'needs ann',
        },
    ],
    [
        'of a module, where someone else took out the old ones',
        "a: $saw('c2').lpf(300, { res: 1 })",
        [
            ['cy', "|'c2'|", "'d2'"],
            ['ann', '300|, { res: 1 }|', ''],
            ['ben', '300||', ', { drive: 3 }'],
        ],
        {
            ann: "a: $saw('c2').lpf(300)",
            ben: 'needs ann',
            cy: "a: $saw('d2').lpf(300, { res: 1 })",
        },
    ],
    [
        'that someone else closes',
        "a: $saw('c2')",
        [
            ['ben', "'c2'||", ', { sync: 3'],
            ['ann', 'sync: 3||', ', fm: 1 }'],
        ],
        {
            ann: "a: $saw('c2', { fm: 1 })",
            ben: "a: $saw('c2', { sync: 3 })",
        },
    ],
    [
        'that someone else closes after more',
        "a: $saw('c2')",
        [
            ['ben', "'c2'||", ', { sync: 3'],
            ['ann', 'sync: 3||', ', fm: 1, shape: 2 }'],
        ],
        {
            ann: "a: $saw('c2', { fm: 1, shape: 2 })",
            ben: "a: $saw('c2', { sync: 3 })",
        },
    ],
    [
        'with a brace that someone else wrote again',
        "a: $saw('c2')",
        [
            ['ben', "'c2'||", ', { sync: 3 }'],
            ['ann', 'sync: 3| }|', ', fm: 1 }'],
        ],
        {
            ann: "a: $saw('c2', { fm: 1 })",
            ben: "a: $saw('c2', { sync: 3 })",
        },
    ],
    [
        'by one who typed other options above them',
        "x: $saw('c')\ny: $sine('e')",
        [
            ['ann', "$saw('c'||", ', { fm: 1 }'],
            ['ben', "$sine('e'||", ', { fm: 2 }'],
            ['ann', 'fm: 2||', ', sync: 3'],
        ],
        {
            ann: "x: $saw('c', { fm: 1 })\ny: $sine('e', { sync: 3 })",
            ben: "x: $saw('c')\ny: $sine('e', { fm: 2 })",
        },
    ],
    [
        'by one who adds a track named as one that is deleted',
        "a: $saw('c')\nx: $sine('e')",
        [
            ['ben', "|a: $saw('c')\n|", ''],
            ['ben', "'e'||", ', { fm: 1 }'],
            ['ann', 'fm: 1||', ', sync: 2'],
            ['ann', '})\n||', "a: $tri('g')\n"],
        ],
        { ann: 'needs ben', ben: "x: $sine('e', { fm: 1 })" },
    ],
];

checkUpdates('new options with entries of others', CASES);
