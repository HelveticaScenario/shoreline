import { type Case, checkUpdates } from './typedCases';

const A = "a: $saw('c2')";
const B = "b: $sine('e4')";
const T = "t: $pulse('g3')";
const N = "n: $pulse('g4', { fm: 32 })";

const REPLACED: readonly Case[] = [
    [
        'by a new one below the blank line, that someone else adds a method to',
        `${A}\n\n${B}`,
        [
            ['cy', `|${A}\n|`, ''],
            ['cy', '\n||b:', `${T}\n`],
            ['bob', `${T}||`, '.amp(5)'],
        ],
        { bob: `${A}\n\n${T}.amp(5)\n${B}`, cy: B },
    ],
    [
        'by a new one that was there first, that someone else adds a method to',
        `${A}\n\n${B}`,
        [
            ['cy', '\n||b:', `${T}\n`],
            ['cy', `|${A}\n|`, ''],
            ['bob', `${T}||`, '\n    .amp(5)'],
        ],
        { bob: `${A}\n\n${T}\n    .amp(5)\n${B}`, cy: B },
    ],
    [
        'as the first of two, by a new one below that someone adds an option to',
        `${A}\n${B}`,
        [
            ['ann', "'e4')||", `\n${N}`],
            ['ann', `|${A}\n${B}\n|`, ''],
            ['cy', 'fm: 32||', ', sync: 35'],
        ],
        { ann: '', cy: `${N.replace('32', '32, sync: 35')}\n${A}\n${B}` },
    ],
    [
        'one by one, by a new one between that someone adds an option to',
        `${A}\n${B}\n${T}`,
        [
            ['ann', "'e4')||", `\n${N}`],
            ['ann', `|${A}\n|`, ''],
            ['ann', `|${B}\n|`, ''],
            ['cy', 'fm: 32||', ', sync: 35'],
        ],
        {
            ann: T,
            cy: [N.replace('32', '32, sync: 35'), A, B, T].join('\n'),
        },
    ],
    [
        'and the one below, by a new one that someone adds an option to',
        `${A}\n${B}\n${T}`,
        [
            ['ann', `|${A}\n${B}|`, ''],
            ['ann', '||\nt:', N],
            ['cy', 'fm: 32||', ', sync: 35'],
        ],
        {
            ann: T,
            cy: [N.replace('32', '32, sync: 35'), A, B, T].join('\n'),
        },
    ],
    [
        'and the one below, by two new ones of which someone edits the first',
        `${A}\n${B}`,
        [
            ['ann', `|${A}\n${B}|`, `${N}\n${T}`],
            ['cy', 'fm: 32||', ', sync: 35'],
        ],
        { ann: T, cy: `${N.replace('32', '32, sync: 35')}\n${A}\n${B}` },
    ],
    [
        'one by one, by two new ones of which someone edits the first',
        `${A}\n${B}`,
        [
            ['ann', `|${A}|`, N],
            ['ann', `|${B}|`, T],
            ['cy', 'fm: 32 })||', '.amp(3)'],
        ],
        { ann: T, cy: `${N}.amp(3)\n${A}\n${B}` },
    ],
    [
        'and two below, by two new ones of which someone edits the first',
        `${A}\n    .lpf(3)\n\n${B}\nd: $noise()\nz: $pink()`,
        [
            ['ann', `|${A}\n    .lpf(3)\n\n${B}\nd: $noise()|`, `${N}\n\n${T}`],
            ['cy', 'fm: 32||', ', sync: 35'],
        ],
        {
            ann: `${T}\nz: $pink()`,
            cy: `${N.replace('32', '32, sync: 35')}\n${A}.lpf(3)\n${B}\nd: $noise()\nz: $pink()`,
        },
    ],
];

const CHAIN = `${B}\n    .amp(2)\n    .lpf(3)`;
const NOTED = CHAIN.replaceAll(/^/gm, '// ');

const COMMENTED_OUT: readonly Case[] = [
    [
        'line by line, below a new one of someone else',
        `${A}\n${CHAIN}`,
        [
            ['ann', '\n||b:', `${T}\n`],
            ['bob', '||b:', '// '],
            ['bob', '||    .amp', '// '],
            ['bob', '||    .lpf', '// '],
        ],
        { ann: `${A}\n${T}\n${CHAIN}`, bob: `${A}\n${NOTED}` },
    ],
    [
        'line by line, below a new one that someone wrote on an empty line',
        `${A}\n${CHAIN}`,
        [
            ['ann', '\n||b:', '\n'],
            ['ann', '\n||\nb:', T],
            ['bob', '||b:', '// '],
            ['bob', '||    .amp', '// '],
            ['bob', '||    .lpf', '// '],
        ],
        { ann: `${A}\n${T}\n${CHAIN}`, bob: `${A}\n${NOTED}` },
    ],
    [
        'only on its first line, below a new one of someone else',
        `${A}\n${CHAIN}`,
        [
            ['ann', '\n||b:', `${T}\n`],
            ['bob', '||b:', '// '],
        ],
        { ann: `${A}\n${T}\n${CHAIN}`, bob: 'needs ann' },
    ],
];

const LAST = "d: $sine('e4', { fm: 21 }).amp(22)";

const DELETED: readonly Case[] = [
    [
        'after someone else deleted its only option',
        `${A}\n${LAST}`,
        [
            ['cy', '|fm: 21|', ''],
            ['bob', `|${LAST.replace('fm: 21', '')}|`, ''],
        ],
        { bob: A },
    ],
    [
        'with its line break, after someone else deleted its only argument',
        `${A}\n${B}`,
        [
            ['cy', "|'e4'|", ''],
            ['bob', '|b: $sine()\n|', ''],
        ],
        { bob: A },
    ],
    [
        'after someone else deleted all its options',
        `${A}\n${LAST}`,
        [
            ['cy', '|, { fm: 21 }|', ''],
            ['bob', `|${LAST.replace(', { fm: 21 }', '')}\n|`, ''],
        ],
        { bob: A },
    ],
];

const TWO = `${A}.dist(3)\n${B}`;
const LINES = `${A}\n    .dist(3)\n${B}`;

const ADDED: readonly Case[] = [
    [
        'below a new method that is before one that someone else deleted',
        TWO,
        [
            ['bob', "'c2')||", '.lpf(800)'],
            ['ann', '|.dist(3)|', ''],
            ['bob', 'lpf(800)||', `\n${T}`],
        ],
        {
            ann: `${A}\n${B}`,
            bob: `${A}.lpf(800).dist(3)\n${T}\n${B}`,
        },
    ],
    [
        'below a new method that is on its own line, before one that someone deleted',
        LINES,
        [
            ['bob', "'c2')||", '\n    .lpf(800)'],
            ['ann', '|\n    .dist(3)|', ''],
            ['bob', 'lpf(800)||', `\n${T}\n${N}`],
        ],
        {
            ann: `${A}\n${B}`,
            bob: `${A}\n    .lpf(800)\n    .dist(3)\n${T}\n${N}\n${B}`,
        },
    ],
    [
        'below a new method that is before two that two others deleted',
        `${A}.dist(3).hpf(9)\n${B}`,
        [
            ['bob', "'c2')||", '.lpf(800)'],
            ['ann', '|.dist(3)|', ''],
            ['cy', '|.hpf(9)|', ''],
            ['bob', 'lpf(800)||', `\n${T}`],
        ],
        {
            ann: `${A}.hpf(9)\n${B}`,
            bob: `${A}.lpf(800).dist(3).hpf(9)\n${T}\n${B}`,
            cy: `${A}.dist(3)\n${B}`,
        },
    ],
    [
        'where two others deleted what was on the lines above it',
        `${A}\n    .dist(3)\n    .hpf(9)\n${B}`,
        [
            ['cy', '|\n    .hpf(9)|', ''],
            ['ann', '|\n    .dist(3)|', ''],
            ['bob', "'c2')||", `\n${T}`],
        ],
        { bob: `${A}.dist(3).hpf(9)\n${T}\n${B}` },
    ],
];

/** Where someone puts a comment after a new method that is before a deleted one. */
const NOTED_ADDED: readonly Case[] = [
    [
        'on its line',
        TWO,
        [
            ['bob', "'c2')||", '.lpf(800)'],
            ['ann', '|.dist(3)|', ''],
            ['bob', 'lpf(800)||', ' // hi'],
        ],
        { ann: `${A}\n${B}`, bob: `${A}.lpf(800).dist(3) // hi\n${B}` },
    ],
    [
        'below it',
        LINES,
        [
            ['bob', "'c2')||", '\n    .lpf(800)'],
            ['ann', '|\n    .dist(3)|', ''],
            ['bob', 'lpf(800)||', '\n// hi'],
        ],
        { ann: `${A}\n${B}`, bob: `${A}.lpf(800).dist(3)\n// hi\n${B}` },
    ],
];

const ARP = `${A}\nb: $arp([11, 12, 13])`;

/** What someone edits in a line that someone else is typing in front of. */
const STARTED: readonly Case[] = [
    [
        'has a value that someone else changes meanwhile',
        ARP,
        [
            ['cy', '||b:', 'n: $tr'],
            ['ann', '|12|', '33'],
            ['cy', '$tr||', "i('31')\n"],
        ],
        {
            ann: ARP.replace('12', '33'),
            cy: ARP.replace('b:', "n: $tri('31')\nb:"),
        },
    ],
    [
        'has a method that someone else adds meanwhile',
        ARP,
        [
            ['cy', '||b:', 'n: $tr'],
            ['ann', '13])||', '.amp(3)'],
            ['cy', '$tr||', "i('31')\n"],
        ],
        {
            ann: `${ARP}.amp(3)`,
            cy: ARP.replace('b:', "n: $tri('31')\nb:"),
        },
    ],
    [
        'plays for someone else before that is done',
        ARP,
        [
            ['cy', '||b:', 'n: $tr'],
            ['ann', '|12|', '33'],
        ],
        { ann: ARP.replace('12', '33') },
    ],
    [
        'is deleted by someone else',
        ARP,
        [
            ['cy', '||b:', 'n: $tr'],
            ['ann', '$tr|b: $arp([11, 12, 13])|', ''],
        ],
        { ann: A },
    ],
    [
        'has a value that someone else changes, in a list',
        "a: $mix([$sine('e4'), $saw('c2')])",
        [
            ['cy', '||$saw', '$tr'],
            ['ann', '|c2|', 'g4'],
            ['cy', '$tr||', 'i(), '],
        ],
        {
            ann: "a: $mix([$sine('e4'), $saw('g4')])",
            cy: "a: $mix([$sine('e4'), $tri(), $saw('c2')])",
        },
    ],
    [
        'starts with a value that both change',
        'a: $arp([2.5, 13])',
        [
            ['cy', '||2.5', '1'],
            ['ann', '12.|5|', '7'],
        ],
        { ann: 'a: $arp([12.7, 13])' },
    ],
    [
        'has an option that someone else changes meanwhile',
        LAST,
        [
            ['cy', '||fm', 'sync'],
            ['ann', '|21|', '22'],
            ['cy', 'sync||', ': 3, '],
        ],
        {
            ann: LAST.replace('21', '22'),
            cy: LAST.replace('fm', 'sync: 3, fm'),
        },
    ],
    [
        'has as its last option one that someone else changes meanwhile',
        "a: $saw('c2', { fm: 1, sync: 2 })",
        [
            ['cy', '||sync', 'pw'],
            ['ann', 'sync: |2|', '7'],
            ['cy', 'pw||', ': 4, '],
        ],
        {
            ann: "a: $saw('c2', { fm: 1, sync: 7 })",
            cy: "a: $saw('c2', { fm: 1, pw: 4, sync: 2 })",
        },
    ],
    [
        'is an option on its own line that someone else changes meanwhile',
        "a: $saw('c2', {\n    fm: 1,\n    sync: 2,\n})",
        [
            ['cy', '||sync', 'pw'],
            ['ann', 'sync: |2|', '7'],
            ['cy', 'pw||', ': 4, '],
        ],
        {
            ann: "a: $saw('c2', { fm: 1, sync: 7 })",
            cy: "a: $saw('c2', { fm: 1, pw: 4, sync: 2 })",
        },
    ],
];

checkUpdates('a track replaced', REPLACED);
checkUpdates('a line that someone types in front of', STARTED);
checkUpdates('a track added', ADDED);
checkUpdates('a comment after a new method', NOTED_ADDED);
checkUpdates('a track deleted', DELETED);
checkUpdates('a track commented out', COMMENTED_OUT);
