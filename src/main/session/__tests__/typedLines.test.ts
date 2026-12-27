import { type Case, checkUpdates } from './typedCases';

const A = "a: $saw('c2').lpf(800, 1)";
const B = "b: $sine('e4').hpf(200)";
const C = "c: $pulse('g3')";
const D = 'd: $noise()';
const X = "x: $tri('a1')";
const PATCH = [A, B, C, D].join('\n');

const CASES: readonly Case[] = [
    [
        'a method on a line of its own, below a new track',
        PATCH,
        [
            ['bob', `${C}\n||`, `${X}\n`],
            ['host', `${X}||`, '\n  .amp(2)'],
        ],
        { host: [A, B, C, `${X}\n  .amp(2)`, D].join('\n') },
    ],
    [
        'a method below a new last track',
        PATCH,
        [
            ['bob', `${D}||`, `\n${X}`],
            ['host', `${X}||`, '\n  .amp(2)'],
        ],
        { host: [A, B, C, D, `${X}\n  .amp(2)`].join('\n') },
    ],
    [
        'a track in place of a line that someone emptied',
        PATCH,
        [
            ['bob', `|${C}|`, ''],
            ['host', `|\n${D}|`, ''],
            ['host', `${B}\n||`, X],
        ],
        { host: [A, B, C, X].join('\n'), bob: [A, B, D].join('\n') },
    ],
    [
        'a track below a blank line, once one above is deleted',
        PATCH,
        [
            ['bob', '\nb||', 'q'],
            ['host', `|${C}|`, ''],
            ['bob', `${B.replace('b', 'bq')}\n||`, `\n${X}`],
        ],
        { bob: [A, B.replace('b', 'bq'), C, X, D].join('\n') },
    ],
    [
        'a track where two deleted the ones above',
        PATCH,
        [
            ['bob', `|\n${B}|`, ''],
            ['fred', `|${A}|`, ''],
            ['host', '||\nc', `${X}\n`],
        ],
        { host: [A, X, B, C, D].join('\n') },
    ],
    [
        'a method on a new track above a renamed one',
        PATCH,
        [
            ['host', `|${B}|`, ''],
            ['bob', '\nc||', 'q'],
            ['bob', `${A}\n||`, `${X}\n`],
            ['host', `${X}||`, '.amp(2)'],
        ],
        { host: [A, `${X}.amp(2)`, C, D].join('\n') },
    ],
    [
        'a track above a renamed one, below another that someone deletes',
        `${PATCH}\n`,
        [
            ['host', `${C}||`, '.amp(2)'],
            ['bob', '\nc||', 'q'],
            ['cy', `${B}\n||`, `${X}\n`],
            ['host', `|${A}\n${B}\n|`, ''],
        ],
        {
            bob: [A, B, C.replace('c:', 'cq:'), D].join('\n'),
            cy: [A, B, X, C, D].join('\n'),
            host: [`${C}.amp(2)`, D].join('\n'),
        },
    ],
    [
        'a track below a renamed one, that someone else adds to',
        PATCH,
        [
            ['bob', 'a||:', 'q'],
            ['bob', `${A.replace('a:', 'aq:')}||`, `\n${X}`],
            ['host', `${X}||`, '.amp(2)'],
        ],
        {
            bob: [A.replace('a:', 'aq:'), B, C, D].join('\n'),
            host: [A, `${X}.amp(2)`, B, C, D].join('\n'),
        },
    ],
    [
        'a track below a renamed one, where someone else deletes the next',
        PATCH,
        [
            ['bob', 'a||:', 'q'],
            ['host', `|\n${B}|`, ''],
            ['bob', `${A.replace('a:', 'aq:')}||`, `\n${X}`],
            ['host', `${X}||`, '.amp(2)'],
        ],
        {
            bob: [A.replace('a:', 'aq:'), B, C, D].join('\n'),
            host: [A, `${X}.amp(2)`, C, D].join('\n'),
        },
    ],
    [
        'the last track typed again below a new one, once an update played',
        PATCH,
        [
            ['bob', `${D}||`, `\n${X}`],
            ['bob', `|${D}|`, ''],
            ['cy', '', 'plays'],
            ['bob', `${X}||`, `\n${D}.amp(2)`],
            ['host', `${X}||`, '.amp(3)'],
        ],
        {
            bob: [A, B, C, '', `${D}.amp(2)`].join('\n'),
            host: [A, B, C, `${X}.amp(3)`, D].join('\n'),
        },
    ],
    [
        'a module on a renamed track, below one that is deleted',
        PATCH,
        [
            ['host', 'b||:', 'q'],
            ['host', `|${A}\n|`, ''],
            ['cy', '\nc||:', 'q'],
            ['host', "'g3')||", '.amp(2)'],
            ['bob', 'hpf(200)||', '.amp(3)'],
        ],
        {
            bob: [A, `${B.replace('b:', 'bq:')}.amp(3)`, C, D].join('\n'),
        },
    ],
    [
        'the last track typed again below a new one, with the one above open',
        [A, B, C].join('\n'),
        [
            ['bob', `|\n${C}|`, ''],
            ['host', '200|)|', ''],
            ['bob', '200||', `\n${X}`],
            ['bob', `${X}||`, `\n${C}.amp(2)`],
        ],
        { bob: [A, B, X, `${C}.amp(2)`].join('\n') },
    ],
    [
        'the last track typed again below a new one, with the one above broken',
        [A, B, C].join('\n'),
        [
            ['bob', `|\n${C}|`, ''],
            ['host', 'hpf(|200)|', ''],
            ['bob', 'hpf(||', `\n${X}`],
            ['bob', `${X}||`, `\n${C.replace('g3', 'e2')}`],
            ['host', '|a1|', 'b1'],
        ],
        { bob: [A, B, C.replace('g3', 'e2')].join('\n') },
    ],
    [
        'the last track typed again below a new one, after an update',
        [A, B, C].join('\n'),
        [
            ['host', `\n|${C}|`, ''],
            ['host', 'hpf(200)\n||', `\n${X}`],
            ['host', 'hpf(|200)|', ''],
            ['bob', '', ''],
            ['host', `${X}||`, `\n${C.replace('g3', 'e2')}`],
            ['bob', '|a1|', 'b1'],
        ],
        { bob: [A, B, X.replace('a1', 'b1'), C].join('\n') },
    ],
    [
        'a renamed track commented out above one that someone deletes',
        PATCH,
        [
            ['cy', '\nb||:', 'q'],
            ['cy', '||bq:', `${X}\n`],
            ['cy', `|${C}|`, ''],
            ['bob', '||bq:', '// '],
        ],
        { bob: 'needs cy' },
    ],
    [
        'a new track commented out above one that someone deletes',
        PATCH,
        [
            ['cy', '\nb||:', 'q'],
            ['cy', `||${C}`, `${X}\n`],
            ['cy', `|${C}|`, ''],
            ['bob', `||${X}`, '// '],
        ],
        { bob: [A, B, C, `// ${X}`, D].join('\n') },
    ],
    [
        'a track below two that are deleted, after an update deletes the first',
        [A, B, C].join('\n'),
        [
            ['cy', `|\n${B}|`, ''],
            ['bob', `|${C}|`, ''],
            ['host', `|${A}|`, ''],
            ['host', '', ''],
            ['host', '||\n', A],
            ['host', '', ''],
            ['cy', `${A}\n||`, `\n${X}`],
        ],
        { bob: [A, B].join('\n'), cy: [A, C, X].join('\n') },
    ],
    [
        'a commented-out track below another that lost its last module',
        PATCH,
        [
            ['host', `${C}||`, '.amp(2)'],
            ['bob', '\nc||', 'q'],
            ['cy', "'e4')|.hpf(200)|", ''],
            ['cy', '||b:', '// '],
            ['cy', '||cq:', '// '],
            ['host', `|// ${C.replace('c:', 'cq:')}.amp(2)\n|`, ''],
        ],
        {
            bob: [A, B, D].join('\n'),
            cy: [A, `// ${B.replace('.hpf(200)', '')}`, C, D].join('\n'),
            host: 'needs bob',
        },
    ],
    [
        'a track in place of one, commented out by someone else',
        PATCH,
        [
            ['bob', `|${A}|`, ''],
            ['bob', '||\nb', X],
            ['bob', `${X}||`, '\n'],
            ['host', `||${X}`, '// '],
        ],
        { host: [`// ${X}`, A, B, C, D].join('\n') },
    ],
    [
        'a track in place of a method, above another',
        "a: $saw('c')\n    .track({ gain: 4 })\nz: $noise()",
        [
            ['ana', "'c')|\n    .track({ gain: 4 })|", ''],
            ['ana', "'c')||", '\nt: $pulse(11)'],
            ['ben', "'c')||", '\nu: $sine(12)'],
        ],
        {
            ana: "a: $saw('c')\nt: $pulse(11)\nz: $noise()",
            ben: "a: $saw('c')\n    .track({ gain: 4 })\nu: $sine(12)\nz: $noise()",
        },
    ],
    [
        'a track on the line of a deleted method, above another',
        "a: $saw('c')\n    .track({ gain: 4 })\nz: $noise()",
        [
            ['ana', "'c')\n|    .track({ gain: 4 })\n|", 't: $pulse(11)\n'],
            ['ben', "'c')||", '\nu: $sine(12)'],
        ],
        {
            ana: "a: $saw('c')\nt: $pulse(11)\nz: $noise()",
            ben: "a: $saw('c')\n    .track({ gain: 4 })\nu: $sine(12)\nz: $noise()",
        },
    ],
    [
        'a track below a comment, once the method there is deleted',
        "a: $saw('c')\n    .track({ gain: 4 })\nz: $noise()",
        [
            ['ana', "'c')|\n    .track({ gain: 4 })|", ''],
            ['ben', "'c')||", ' // loud'],
            ['ben', 'loud||', '\nu: $sine(12)'],
        ],
        {
            ana: "a: $saw('c')\nz: $noise()",
            ben: "a: $saw('c')\n    .track({ gain: 4 }) // loud\nu: $sine(12)\nz: $noise()",
        },
    ],
    [
        'a track in place of a method on the same line',
        "a: $saw('c').amp(3)\nz: $noise()",
        [
            ['ana', "'c')|.amp(3)|", '\nt: $pulse(11)'],
            ['ben', "'c')||", '\nu: $sine(12)'],
        ],
        {
            ana: "a: $saw('c')\nt: $pulse(11)\nz: $noise()",
            ben: "a: $saw('c').amp(3)\nu: $sine(12)\nz: $noise()",
        },
    ],
];

checkUpdates('new lines', CASES);
