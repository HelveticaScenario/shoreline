import { type Case, checkUpdates } from './typedCases';

const SAW = "x: $saw('c')";
const OPTIONS = ', {\n    fm: 1,\n    pw: 2,\n}';

const ENTRIES: readonly Case[] = [
    [
        'put below a comment, after a comma that goes before it',
        "x: $saw('c', {\n    fm: 1 // depth\n})",
        [
            ['fred', 'fm: 1||', ','],
            ['fred', '// depth||', '\n    pw: 2'],
            ['bob', '||pw', 'sync: 3, '],
        ],
        {
            bob: "x: $saw('c', {\n    fm: 1, // depth\n    sync: 3,\n})",
            fred: "x: $saw('c', {\n    fm: 1, // depth\n    pw: 2\n})",
        },
    ],
    [
        'that nobody closed yet',
        "x: $saw('c', { fm: 3 })",
        [
            ['ana', '||fm', 'pw: $sine('],
            ['ben', 'fm: |3|', '4'],
        ],
        { ana: 'refused' },
    ],
    [
        'that someone writes a comment after',
        SAW,
        [
            ['bob', "'c'||", OPTIONS],
            ['fred', 'fm: 1,||', ' // hi'],
        ],
        { bob: "x: $saw('c', {\n    fm: 1,\n    pw: 2,\n})" },
    ],
    [
        'that someone writes a comment above',
        SAW,
        [
            ['bob', "'c'||", OPTIONS],
            ['fred', '{||', "\n    // fred's"],
        ],
        { bob: "x: $saw('c', {\n    fm: 1,\n    pw: 2,\n})" },
    ],
    [
        'that someone comments out',
        "x: $saw('c', {\n    gate: 1,\n})",
        [
            ['bob', 'gate: 1,||', '\n    fm: 1,'],
            ['fred', '||fm', '// '],
        ],
        {
            bob: "x: $saw('c', {\n    gate: 1,\n})",
            fred: "x: $saw('c', {\n    gate: 1,\n    // fm: 1,\n})",
        },
    ],
    [
        'that someone writes a comment after the comma of',
        SAW,
        [
            ['bob', "'c'||", ', {\n    fm: 1,\n}'],
            ['fred', 'fm: 1,||', ' // hi'],
        ],
        { bob: "x: $saw('c', {\n    fm: 1,\n})" },
    ],
    [
        'that someone writes half a comment after',
        SAW,
        [
            ['bob', "'c'||", ', {\n    fm: 1,\n}'],
            ['fred', 'fm: 1,||', ' /'],
        ],
        { bob: "x: $saw('c', {\n    fm: 1,\n})" },
    ],
    [
        'that someone comments out and back in',
        SAW,
        [
            ['bob', "'c'||", ', {\n    fm: 1,\n}'],
            ['fred', '||fm', '// '],
            ['fred', '|// |', ''],
        ],
        { bob: "x: $saw('c', {\n    fm: 1,\n})", fred: SAW },
    ],
    [
        'put beside one that someone else then writes a comment on',
        "x: $saw('c', {\n    fm: 1, // one\n    pw: 2,\n})",
        [
            ['cy', '// one||', '\n    fmMode: 3,'],
            ['ana', 'fmMode: 3,||', ' // new'],
            ['cy', '// one||', '\n    gate: 4,'],
            ['ana', 'gate: 4,||', ' // too'],
        ],
        {
            ana: "x: $saw('c', {\n    fm: 1, // one // too // new\n    pw: 2,\n})",
            cy: "x: $saw('c', {\n    fm: 1, // one\n    gate: 4,\n    fmMode: 3,\n    pw: 2,\n})",
        },
    ],
    [
        'put before a comment that someone else wrote for one they deleted',
        'a: $arp([\n    1,\n    2\n])\nz: $noise()',
        [
            ['ben', '1,\n    ||2', '11, '],
            ['ana', '11|, 2|', ''],
            ['ana', '11||', ' // low'],
            ['ben', '11||', ', 12'],
        ],
        {
            ana: 'a: $arp([\n    1, // low\n])\nz: $noise()',
            ben: 'a: $arp([\n    1,\n    11, 12, 2\n])\nz: $noise()',
        },
    ],
    [
        'put between two that someone else writes a comment on',
        'a: $arp([\n    1,\n    2\n])\nz: $noise()',
        [
            ['ben', '1,||', '\n    11,'],
            ['ana', '11,||', ' // high'],
            ['ana', '||1,\n', '12,\n    '],
            ['ana', '1,||\n    11', ' // low'],
        ],
        {
            ana: 'a: $arp([\n    12,\n    1, // low\n     // high\n    2\n])\nz: $noise()',
            ben: 'a: $arp([\n    1,\n    11,\n    2\n])\nz: $noise()',
        },
    ],
    [
        'with a comment typed above a new one, once another is put there',
        "a: $saw('c', {\n    fm: 1, // one\n    pw: 2 // two\n})\nz: $noise()",
        [
            ['ana', '// one||', '\n    fmMode: 11,'],
            ['ben', '// one\n||', '    gate: 12,\n'],
            ['ana', '// one\n||', '    phase: 13,\n'],
            ['ben', 'phase: 13,||', ' // hi'],
        ],
        {
            ana: "a: $saw('c', {\n    fm: 1, // one\n    phase: 13,\n    fmMode: 11,\n    pw: 2 // two\n})\nz: $noise()",
            ben: "a: $saw('c', {\n    fm: 1, // one\n     // hi\n    gate: 12,\n    pw: 2 // two\n})\nz: $noise()",
        },
    ],
];

const LIST = 'a: $arp([\n    1,\n    3,\n])\nz: $noise()';

const VALUES: readonly Case[] = [
    [
        'that someone writes a comment after',
        LIST,
        [
            ['cy', '    ||3', '2,\n    '],
            ['ana', '2,||', ' // hi'],
        ],
        {
            ana: 'a: $arp([\n    1,\n     // hi\n    3,\n])\nz: $noise()',
            cy: 'a: $arp([\n    1,\n    2,\n    3,\n])\nz: $noise()',
        },
    ],
];

const NOISES = 'a: $noise(1)\nb: $noise(2)\nc: $noise(3)\nd: $noise(4)';

const TRACKS: readonly Case[] = [
    [
        'that someone comments out where someone else deleted a method',
        "a: $saw('c').lpf(800)\nb: $noise()",
        [
            ['ana', '|.lpf(800)|', ''],
            ['cy', "'c')||", '.amp(2)'],
            ['cy', '||a:', '// '],
        ],
        {
            ana: "a: $saw('c')\nb: $noise()",
            cy: "// a: $saw('c').amp(2).lpf(800)\nb: $noise()",
        },
    ],
    [
        'commented out, then deleted by someone else, above another such',
        "a: $saw('c2').lpf(800, 1)\nb: $sine('e4').hpf(200)\nc: $pulse('g3')\nd: $noise()",
        [
            ['ana', '||b:', '// '],
            ['ben', '||c:', '// '],
            ['ben', "|// b: $sine('e4').hpf(200)\n|", ''],
        ],
        {
            ana: "a: $saw('c2').lpf(800, 1)\nb: $sine('e4').hpf(200)\nc: $pulse('g3')\nd: $noise()",
            ben: "a: $saw('c2').lpf(800, 1)\n// c: $pulse('g3')\nd: $noise()",
        },
    ],
    [
        'commented out, then deleted a part at a time, above another such',
        NOISES,
        [
            ['ana', '||b:', '// '],
            ['ben', '||c:', '// '],
            ['ben', '// |b: $noise(2)\n|// c', ''],
            ['ben', '//| |// c', ''],
            ['ben', '/|/|// c', ''],
            ['ben', '|/|// c', ''],
        ],
        {
            ana: NOISES,
            ben: 'a: $noise(1)\n// c: $noise(3)\nd: $noise(4)',
        },
    ],
    [
        'commented out, then deleted in two parts, above another such',
        NOISES,
        [
            ['ana', '||b:', '// '],
            ['ben', '||c:', '// '],
            ['ben', '// |b: $noise(2)\n|// c', ''],
            ['ben', '|// |// c', ''],
        ],
        {
            ana: NOISES,
            ben: 'a: $noise(1)\n// c: $noise(3)\nd: $noise(4)',
        },
    ],
];

const MODULES: readonly Case[] = [
    [
        'beside a new one, finished by someone else',
        "lead: $sine('e4').hpf(300)",
        [
            ['host', ')||.hpf', '.reverb(1)'],
            ['host', "'e4')||", '.amp(1)'],
            ['host', '.amp(1||', ' +'],
            ['g1', '.amp(1| +|', ''],
        ],
        {
            host: "lead: $sine('e4').reverb(1).hpf(300)",
            g1: "lead: $sine('e4').amp(1).hpf(300)",
        },
    ],
    [
        'before a new one, finished by someone else',
        "kick: $sine('e4').amp(4)",
        [
            ['g1', '.amp(4)||', '.hpf(1)'],
            ['g1', '.amp(|4)|', ''],
            ['host', '.amp(||', '1)'],
        ],
        {
            g1: "kick: $sine('e4').amp(4).hpf(1)",
            host: "kick: $sine('e4').amp(1)",
        },
    ],
    [
        'typed back by someone else',
        "bass: $saw('c2').lpf(3).reverb(2)",
        [
            ['g1', '.reverb(|2|', '4.5'],
            ['host', '.reverb(|4.5)|', ''],
            ['host', '.reverb(||', '4.5)'],
        ],
        {
            g1: "bass: $saw('c2').lpf(3).reverb(4.5)",
            host: "bass: $saw('c2').lpf(3).reverb(2)",
        },
    ],
];

checkUpdates('entries', ENTRIES);
checkUpdates('values', VALUES);
checkUpdates('tracks', TRACKS);
checkUpdates('modules', MODULES);
