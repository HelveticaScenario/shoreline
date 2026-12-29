import { type Case, checkUpdates } from './typedCases';

const OPTION = "b: $sine('e4', {\n    fm: 21,\n})";
const LIST = "b: $mix([\n    $sine('e4'),\n    $saw('c2'),\n])";
const CHAIN = "a: $saw('c')\n    .lpf(800)\n    .pan(1)\nb: $noise()";

/** What plays beside a line that someone commented out, on another line. */
const BESIDE: readonly Case[] = [
    [
        'an option, after a new one on the next line',
        OPTION,
        [
            ['ann', '21,||', '\n    sync: 31,'],
            ['bob', '||fm: 21', '// '],
            ['bob', 'sync: 31||', ', shape: 32'],
        ],
        { bob: "b: $sine('e4', {\n    // fm: 21,\n    shape: 32\n})" },
    ],
    [
        'an option, after the comma of a new one on the next line',
        OPTION,
        [
            ['ann', '21,||', '\n    sync: 31,'],
            ['bob', '||fm: 21', '// '],
            ['bob', 'sync: 31,||', ' shape: 32'],
        ],
        { bob: "b: $sine('e4', {\n    // fm: 21,\n    shape: 32\n})" },
    ],
    [
        'an option, before a new one on the next line',
        OPTION,
        [
            ['ann', '21,||', '\n    sync: 31,'],
            ['bob', '||fm: 21', '// '],
            ['bob', '||sync', 'shape: 32, '],
        ],
        { bob: "b: $sine('e4', {\n    // fm: 21,\n    shape: 32,\n})" },
    ],
    [
        'a method, after a new one on the next line',
        "b: $sine('e4')\n    .lpf(3)",
        [
            ['ann', 'lpf(3)||', '\n    .hpf(5)'],
            ['bob', '||.lpf(3)', '// '],
            ['bob', 'hpf(5)||', '.amp(4)'],
        ],
        { bob: "b: $sine('e4')\n    // .lpf(3)\n    .amp(4)" },
    ],
    [
        'an entry, after a new one on the next line',
        LIST,
        [
            ['ann', "'c2'),||", '\n    $noise(),'],
            ['bob', "||$saw('c2')", '// '],
            ['bob', '$noise(),||', " $tri('a1'),"],
        ],
        {
            bob: "b: $mix([\n    $sine('e4'),\n    // $saw('c2'),\n    $tri('a1'),\n])",
        },
    ],
    [
        'a method that was on the line, below a new one',
        "b: $sine('e4')\n    .lpf(3).amp(2)",
        [
            ['ann', '.lpf(3)||', '\n    .hpf(5)\n    '],
            ['bob', '||.lpf(3)', '// '],
        ],
        { bob: "b: $sine('e4')\n    // .lpf(3)\n    .amp(2)" },
    ],
];

/** What someone comments out right before what someone else changed. */
const CHANGED: readonly Case[] = [
    [
        'a statement',
        "kick: $sine('c').out()\n$noise().hpf(3).out()",
        [
            ['fred', '|$noise|()', '$pink'],
            ['bob', '||$pink', '// mute '],
        ],
        { bob: "kick: $sine('c').out()\n// mute $noise().hpf(3).out()" },
    ],
    [
        'a statement, after an update',
        "kick: $sine('c').out()\n$noise().hpf(3).out()",
        [
            ['fred', '|$noise|()', '$pink'],
            ['bob', '||$pink', '// mute '],
            ['bob', '', ''],
        ],
        { fred: "kick: $sine('c').out()\n// mute $pink().hpf(3).out()" },
    ],
    [
        'a method',
        CHAIN,
        [
            ['fred', '.|lpf|', 'hpf'],
            ['bob', '||.hpf', '// off '],
        ],
        { bob: CHAIN.replace('.lpf', '// off .lpf') },
    ],
    [
        'an entry',
        LIST,
        [
            ['fred', '|$saw|', '$tri'],
            ['bob', '||$tri', '// off '],
        ],
        { bob: LIST.replace('$saw', '// off $saw') },
    ],
    [
        'part of a line',
        'a: $arp([\n    1, 2,\n    3,\n])',
        [
            ['fred', '1, |2|', '7'],
            ['bob', '1, ||7', '// was '],
        ],
        { bob: 'a: $arp([\n    1, // was 2,\n    3,\n])' },
    ],
    [
        'an option, before someone else deletes it',
        OPTION,
        [
            ['bob', '||fm', '// off '],
            ['fred', '// off |fm: 21,|', ''],
        ],
        { bob: OPTION.replace('fm', '// off fm') },
    ],
    [
        'nothing, once someone else deleted what was there',
        CHAIN,
        [
            ['fred', '|.lpf(800)|', ''],
            ['bob', '    ||\n    .pan', '// dark'],
        ],
        { bob: CHAIN.replace('.lpf', '// dark\n    .lpf') },
    ],
    [
        'nothing, after what someone else deleted on the line',
        "a: $saw('c').lpf(3)\nb: $noise()",
        [
            ['fred', '|.lpf(3)|', ''],
            ['bob', "'c')||", ' // dark'],
        ],
        { bob: "a: $saw('c').lpf(3) // dark\nb: $noise()" },
    ],
    [
        'the lines of a track, from the last to the first',
        CHAIN,
        [
            ['fred', '|800|', '900'],
            ['bob', "$saw('c')||", '.pan(5)'],
            ['bob', '||.pan(1)', '// '],
            ['bob', '||.lpf', '// '],
            ['bob', '||a:', '// '],
        ],
        {
            bob: "// a: $saw('c').pan(5)\n    // .lpf(800)\n    // .pan(1)\nb: $noise()",
        },
    ],
];

const PAIR = "a: $saw('c', {\n    fm: 1,\n    pw: 2,\n})";

/** What plays below a comment, and someone else deleted. */
const BELOW: readonly Case[] = [
    [
        'an option that was first',
        PAIR,
        [
            ['ann', '||fm', 'sync: 3,\n    '],
            ['ann', 'sync: 3,||', ' // hi'],
            ['bob', '// hi|\n    fm: 1,|', ''],
        ],
        { ann: PAIR.replace('fm', 'sync: 3, // hi\n    fm') },
    ],
    [
        'an option that was last',
        PAIR,
        [
            ['ann', '||pw', 'sync: 3,\n    '],
            ['ann', 'sync: 3,||', ' // hi'],
            ['bob', '// hi|\n    pw: 2,|', ''],
        ],
        { ann: PAIR.replace('pw', 'sync: 3, // hi\n    pw') },
    ],
    [
        'an option, once the new code is deleted',
        PAIR,
        [
            ['ann', '||fm', 'sync: 3,\n    '],
            ['ann', 'sync: 3,||', ' // hi'],
            ['ann', '|sync: 3,| // hi', ''],
            ['bob', '// hi|\n    fm: 1,|', ''],
        ],
        { ann: PAIR.replace('fm', '// hi\n    fm') },
    ],
];

const NOTED = "// a: $saw('c2', { fm: 1 })\nb: $sine('e4')";

/** What is written in code that someone else took out of a comment. */
const TAKEN_OUT: readonly Case[] = [
    [
        'a value',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['bob', 'fm: |1|', '7'],
        ],
        { ann: NOTED.replace('// ', ''), bob: 'needs ann' },
    ],
    [
        'a method',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['bob', '1 })||', '.hpf(5)'],
        ],
        { ann: NOTED.replace('// ', ''), bob: 'needs ann' },
    ],
    [
        'a method on its own line',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['bob', '1 })||', '\n    .hpf(5)'],
        ],
        { ann: NOTED.replace('// ', ''), bob: 'needs ann' },
    ],
    [
        'a value, before it is taken out',
        NOTED,
        [
            ['bob', 'fm: |1|', '7'],
            ['ann', '|// |a:', ''],
        ],
        { ann: NOTED.replace('// ', ''), bob: 'needs ann' },
    ],
    [
        'the value of an option',
        OPTION.replace('fm', '// fm'),
        [
            ['ann', '|// |fm', ''],
            ['bob', '|21|', '22'],
        ],
        { ann: OPTION, bob: 'needs ann' },
    ],
    [
        'the value of a method',
        CHAIN.replace('.lpf', '// .lpf'),
        [
            ['ann', '|// |.lpf', ''],
            ['bob', '|800|', '900'],
        ],
        { ann: CHAIN, bob: 'needs ann' },
    ],
    [
        'a comment',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['bob', '1 })||', ' // dark'],
        ],
        { bob: NOTED.replace('})', '}) // dark') },
    ],
    [
        'a value, once whoever took it out has added a method',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['ann', '1 })||', '.amp(3)'],
            ['bob', 'fm: |1|', '7'],
        ],
        { ann: NOTED.slice(3).replace('})', '}).amp(3)'), bob: 'needs ann' },
    ],
    [
        'a value, once whoever took it out has changed another',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['ann', '|c2|', 'd4'],
            ['bob', 'fm: |1|', '7'],
        ],
        { ann: NOTED.slice(3).replace('c2', 'd4'), bob: 'needs ann' },
    ],
    [
        'the same value as whoever took it out',
        NOTED,
        [
            ['ann', '|// |a:', ''],
            ['ann', '|c2|', 'd4'],
            ['bob', '|d4|', 'd5'],
        ],
        { ann: NOTED.slice(3), bob: 'needs ann' },
    ],
    [
        'a track below its two lines',
        "// a: $saw('c2')\n//     .lpf(3)\nb: $sine('e4')",
        [
            ['ann', '|// |a:', ''],
            ['ann', '|// |    .lpf', ''],
            ['bob', '.lpf(3)||', '\nt: $noise()'],
        ],
        {
            ann: "a: $saw('c2')\n    .lpf(3)\nb: $sine('e4')",
            bob: "// a: $saw('c2')\n//     .lpf(3)\nt: $noise()\nb: $sine('e4')",
        },
    ],
];

const LAST = "a: $saw('c2')\nd: $lpf($saw('c3'), 800)";

/** A comma before the first argument of the last statement, in a comment. */
const NO_CODE: readonly Case[] = [
    [
        'once that is commented out',
        LAST,
        [
            ['cy', '||d:', '// '],
            ['ann', '$lpf(||', ', '],
            ['bob', '|c2|', 'e2'],
        ],
        {
            ann: 'needs cy',
            bob: LAST.replace('c2', 'e2'),
            cy: LAST.replace('d:', '// d:'),
        },
    ],
    [
        'before that is commented out',
        LAST,
        [
            ['ann', '$lpf(||', ', '],
            ['cy', '||d:', '// '],
            ['bob', '|c2|', 'e2'],
        ],
        {
            bob: LAST.replace('c2', 'e2'),
            cy: LAST.replace('d:', '// d:'),
        },
    ],
];

checkUpdates('a comma before all of a call', NO_CODE);
checkUpdates('below a line that is commented out', BESIDE);
checkUpdates('below a comment, and deleted by someone else', BELOW);
checkUpdates('in what someone else takes out of a comment', TAKEN_OUT);
checkUpdates('commented out where someone else changed it', CHANGED);
