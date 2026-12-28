import { type Case, checkUpdates } from './typedCases';

const TRACKS = "a: $saw('c2')\nb: $sine('e4').amp(4)\nc: $noise()\nd: $pink()";
const CHAIN = "a: $saw('c')\n    .lpf(3).hpf(4)\n    .amp(5)";
const OPTIONS = "a: $saw('c', {\n    fm: 1, sync: 2,\n    pw: 3,\n})";
const LIST = 'a: $arp([\n    11, 12, 13,\n    14,\n])';

/** Whoever comments the line out has all of it in the comment. */
const BROKEN_IN_TWO: readonly Case[] = [
    [
        'before a method',
        CHAIN,
        [
            ['bob', '||.lpf', '// '],
            ['ann', '.lpf(3)||', '\n    '],
        ],
        { bob: CHAIN.replace('.lpf', '// .lpf') },
    ],
    [
        'by a new method in a track',
        TRACKS,
        [
            ['bob', '||b:', '// '],
            ['ann', "'e4')||", '\n    .dly(32)'],
        ],
        { bob: TRACKS.replace('b:', '// b:') },
    ],
    [
        'before an option',
        OPTIONS,
        [
            ['bob', '||fm:', '// '],
            ['ann', 'fm: 1,||', '\n    '],
        ],
        { bob: OPTIONS.replace('fm', '// fm') },
    ],
    [
        'by a new entry of a list',
        LIST,
        [
            ['bob', '||11', '// '],
            ['ann', '11,||', '\n    15, '],
        ],
        { bob: LIST.replace('11', '// 11') },
    ],
];

/** What someone writes in the line that they comment out. */
const WRITTEN_IN: readonly Case[] = [
    [
        'a method, before one that someone else deleted',
        TRACKS,
        [
            ['cy', '|.amp(4)|', ''],
            ['ann', '||b:', '// '],
            ['ann', "'e4')||", '.dist(31)'],
        ],
        {
            ann: TRACKS.replace('b:', '// b:').replace('.amp', '.dist(31).amp'),
            cy: TRACKS.replace('.amp(4)', ''),
        },
    ],
    [
        'an option, before one that someone else deleted',
        OPTIONS,
        [
            ['cy', '|, sync: 2|', ''],
            ['ann', '||fm:', '// '],
            ['ann', 'fm: 1||', ', gate: 4'],
        ],
        { cy: OPTIONS.replace(', sync: 2', '') },
    ],
];

/** Code that plays below a comment after new code, and someone else deleted. */
const AFTER_NEW: readonly Case[] = [
    [
        'an option',
        OPTIONS.replace(', sync: 2', ''),
        [
            ['bob', '||fm', 'q: 4, '],
            ['ann', '|fm: 1,|', ''],
            ['bob', 'q: 4,||', ' // hi'],
        ],
        { bob: OPTIONS.replace('fm: 1, sync: 2', 'q: 4, // hi\n    fm: 1') },
    ],
    [
        'an entry of a list',
        'a: $arp([\n    11,\n    12,\n])',
        [
            ['bob', '||11', '9, '],
            ['ann', '|11,|', ''],
            ['bob', '9,||', ' // hi'],
        ],
        { bob: 'a: $arp([\n    9, // hi\n    11,\n    12,\n])' },
    ],
];

const [A, B, C, D] = TRACKS.split('\n');

/** A line with others' edits right above or below it. */
const BESIDE: readonly Case[] = [
    ...['\n', '\n\n'].map((between): Case => [
        `below a track that they and one that someone deleted, with ${JSON.stringify(between)} between`,
        [A, B, C, D].join(between),
        [
            ['ann', `|${B}${between}|`, ''],
            ['bob', `|${A}${between}|`, ''],
            ['bob', '||c:', '// '],
        ],
        {
            ann: [A, C, D].join('\n'),
            bob: [B, `// ${C}`, D].join('\n'),
        },
    ]),
    [
        'that someone added between two methods',
        "a: $saw('c2')\n    .lpf(3)\n    .hpf(5)",
        [
            ['ann', '.lpf(3)||', '\n    .amp(4)'],
            ['bob', '||.amp', '// '],
        ],
        {
            ann: "a: $saw('c2')\n    .lpf(3)\n    .hpf(5)",
            bob: "a: $saw('c2')\n    .lpf(3)\n    // .amp(4)\n    .hpf(5)",
        },
    ],
    [
        'that someone added between two options',
        "a: $saw('c2', {\n    fm: 1,\n    pw: 2,\n})",
        [
            ['ann', 'fm: 1,||', '\n    sync: 3,'],
            ['bob', '||fm', '// '],
            ['bob', '||sync', '// '],
        ],
        {
            ann: "a: $saw('c2', {\n    fm: 1,\n    pw: 2,\n})",
            bob: "a: $saw('c2', {\n    // fm: 1,\n    // sync: 3,\n    pw: 2,\n})",
        },
    ],
];

checkUpdates('a commented out line that someone else breaks', BROKEN_IN_TWO);
checkUpdates('written in a line that is commented out', WRITTEN_IN);
checkUpdates('below a comment after new code', AFTER_NEW);
checkUpdates('a line commented out', BESIDE);
