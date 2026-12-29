import { type Case, checkUpdates } from './typedCases';

const CASES: readonly Case[] = [
    [
        'put into a list where another just was',
        'a: $arp([1, 2, 3])',
        [
            ['bob', '[1||, 2', ', 4'],
            ['ann', '[1, ||4', '5, '],
        ],
        { bob: 'a: $arp([1, 4, 2, 3])', ann: 'a: $arp([1, 5, 2, 3])' },
    ],
    [
        'put before a value of two digits',
        'a: $arp([1, 2, 3])',
        [
            ['bob', '[1||, 2', ', 47'],
            ['ann', '[1, ||47', '5, '],
        ],
        { bob: 'a: $arp([1, 47, 2, 3])', ann: 'a: $arp([1, 5, 2, 3])' },
    ],
    [
        'changed right after someone added it',
        'const x = [1, 2]',
        [
            ['bob', '[1||, 2', ', 3'],
            ['ann', '|3|', '4'],
        ],
        { bob: 'const x = [1, 2]', ann: 'const x = [1, 4, 2]' },
    ],
    [
        'put after one that someone just added',
        'a: $arp([1, 2, 3])',
        [
            ['bob', '[1||, 2', ', 4'],
            ['ann', '4||', ', 5'],
        ],
        { bob: 'a: $arp([1, 4, 2, 3])', ann: 'a: $arp([1, 5, 2, 3])' },
    ],
    [
        'put before a new one, whose performer then changes another',
        'a: $arp([1, 2, 3])',
        [
            ['ann', '[1, ||', '4, '],
            ['bob', '[1, ||4', '5, '],
            ['ann', '|1|', '7'],
        ],
        { bob: 'a: $arp([1, 5, 2, 3])', ann: 'a: $arp([7, 4, 2, 3])' },
    ],
    [
        'put before a new one, whose performer then deletes another',
        "a: $mix([$sine('c'), $saw('d')])",
        [
            ['ann', '||$saw', "$tri('e'), "],
            ['bob', '||$tri', "$pulse('f'), "],
            ['ann', "|$sine('c'), |", ''],
        ],
        {
            bob: "a: $mix([$sine('c'), $pulse('f'), $saw('d')])",
            ann: "a: $mix([$tri('e'), $saw('d')])",
        },
    ],
    [
        'put after a new one that has a comma after it',
        'a: $arp([1, 2, 3])',
        [
            ['bob', '[1, ||', '4, '],
            ['ann', '4||', ', 5'],
        ],
        { bob: 'a: $arp([1, 4, 2, 3])', ann: 'a: $arp([1, 5, 2, 3])' },
    ],
    [
        'deleted right before one that someone else deleted',
        "a: $mix([$sine('c'), $saw('d')])\nb: $mix([$sine('c'), $saw('d'), $pulse('e')])",
        [
            ['bob', "$sine('c')|, $saw('d')|])", ''],
            ['ann', "|$sine('c')|])", ''],
            ['fred', "$sine('c'), |$saw('d')|", ''],
        ],
        {
            ann: "a: $mix([$saw('d')])\nb: $mix([$sine('c'), $saw('d'), $pulse('e')])",
        },
    ],
    [
        'put after a new one at the start of a list',
        'x: $saw([1, 3])',
        [
            ['bob', '[1||', ', 2'],
            ['fred', '2||', ', 5'],
        ],
        { bob: 'x: $saw([1, 2, 3])', fred: 'x: $saw([1, 5, 3])' },
    ],
    [
        'put after a bracket and a space',
        'x: $mix([ $noise() ])',
        [
            ['fred', '[ ||', "$saw('a'), "],
            ['bob', '[ ||', "$sine('b'), "],
        ],
        {
            bob: "x: $mix([ $sine('b'), $noise() ])",
            fred: "x: $mix([ $saw('a'), $noise() ])",
        },
    ],
    [
        'that are names, put after the same one',
        'const a = $saw(1)\nconst b = $saw(2)\nconst d = $saw(3)\nconst e = $saw(4)\nx: $mix([a, d])',
        [
            ['bob', '[a||', ', b'],
            ['ana', '[a||', ', e'],
        ],
        {
            bob: 'const a = $saw(1)\nconst b = $saw(2)\nconst d = $saw(3)\nconst e = $saw(4)\nx: $mix([a, b, d])',
            ana: 'const a = $saw(1)\nconst b = $saw(2)\nconst d = $saw(3)\nconst e = $saw(4)\nx: $mix([a, e, d])',
        },
    ],
    [
        'put before a new negative number',
        'x: $saw([0, 3])',
        [
            ['bob', '3||', ', 12, -5'],
            ['fred', '||-5', '7, '],
        ],
        { bob: 'x: $saw([0, 3, 12, -5])', fred: 'x: $saw([0, 3, 7])' },
    ],
    [
        'that are negative, on a line below a new one',
        'x: $saw([\n    0,\n    3\n])',
        [
            ['fred', '3||', ',\n    5,'],
            ['bob', '5,||', '\n    -7,'],
        ],
        {
            bob: 'x: $saw([\n    0,\n    3,\n    -7,\n])',
            fred: 'x: $saw([\n    0,\n    3,\n    5,\n])',
        },
    ],
    [
        'put after a sum that someone made of one',
        'x: $saw([0, 3])',
        [
            ['bob', '3||', ' - 5'],
            ['fred', '5||', ', 7'],
        ],
        { bob: 'x: $saw([0, 3 - 5])', fred: 'x: $saw([0, 3, 7])' },
    ],
    [
        'put between new ones, once another is deleted',
        "x: $mix([$saw('m1', { fm: 1 }), $noise(5)])",
        [
            ['cy', '|, $noise(5)|', ''],
            ['cy', '||$saw', '11, '],
            ['cy', '||$saw', '$sine(12), '],
            ['ana', '||$sine', '13, '],
        ],
        { ana: "x: $mix([13, $saw('m1', { fm: 1 }), $noise(5)])" },
    ],
    [
        'wrapped in a call, once the next is deleted',
        "x: $mix([$saw('a'), $saw('b')])",
        [
            ['ben', "|, $saw('b')|", ''],
            ['cy', "[||$saw('a')", '$lpf('],
            ['cy', "$saw('a')||", ", '500hz')"],
        ],
        {
            ben: "x: $mix([$saw('a')])",
            cy: "x: $mix([$lpf($saw('a'), '500hz'), $saw('b')])",
        },
    ],
    [
        'wrapped in a list, once the options after it are deleted',
        "x: $saw('c', { fm: 1 })",
        [
            ['ben', '|, { fm: 1 }|', ''],
            ['cy', "saw(||'c'", '['],
            ['cy', "'c'||", ", 'e']"],
        ],
        { ben: "x: $saw('c')", cy: "x: $saw(['c', 'e'], { fm: 1 })" },
    ],
    [
        'wrapped in an option, once the next is deleted',
        "x: $saw('c', { fm: $sine(1), sync: 2 })",
        [
            ['ben', '|, sync: 2|', ''],
            ['cy', 'fm: ||', '$scale('],
            ['cy', '$sine(1)||', ', 3)'],
        ],
        {
            ben: "x: $saw('c', { fm: $sine(1) })",
            cy: "x: $saw('c', { fm: $scale($sine(1), 3), sync: 2 })",
        },
    ],
    [
        'wrapped in a call between two, once the next is deleted',
        "x: $mix([$saw('a'), $saw('b'), $saw('c')])",
        [
            ['ben', "|, $saw('b')|", ''],
            ['cy', "[||$saw('a')", '$lpf('],
            ['cy', "$saw('a')||", ", '500hz')"],
        ],
        {
            ben: "x: $mix([$saw('a'), $saw('c')])",
            cy: "x: $mix([$lpf($saw('a'), '500hz'), $saw('b'), $saw('c')])",
        },
    ],
    [
        'changed in a new pair',
        'a: $arrange([4, verse], [8, chorus])',
        [
            ['ben', 'verse]||', ', [2, chorus]'],
            ['cy', '[|2|', '16'],
        ],
        {
            ben: 'a: $arrange([4, verse], [8, chorus])',
            cy: 'a: $arrange([4, verse], [16, chorus], [8, chorus])',
        },
    ],
    [
        'changed in a new argument of a function in the patch',
        "a: mix($saw('c'), $saw('d'))",
        [
            ['ben', "$saw('c')||", ", $saw('e')"],
            ['cy', "'|e|", 'f'],
        ],
        {
            ben: "a: mix($saw('c'), $saw('d'))",
            cy: "a: mix($saw('c'), $saw('f'), $saw('d'))",
        },
    ],
    [
        'deleted from a new list',
        "x: $saw('c2').lpf(400)",
        [
            ['ana', '400||', ', [1, 2]'],
            ['ben', '[|1, |2', ''],
        ],
        { ana: "x: $saw('c2').lpf(400)", ben: "x: $saw('c2').lpf(400, [2])" },
    ],
    [
        'deleted from a new band',
        "x: $saw('c').eq({ sections: [{ freq: 100 }] })",
        [
            ['ana', '{ freq: 100 }||', ', { freq: 200, gain: 3, q: 1 }'],
            ['ben', '200, |gain: 3, |', ''],
        ],
        {
            ana: "x: $saw('c').eq({ sections: [{ freq: 100 }] })",
            ben: "x: $saw('c').eq({ sections: [{ freq: 100 }, { freq: 200, q: 1 }] })",
        },
    ],
    [
        'deleted from new options of a function in the patch',
        'const f = (o) => $saw(o.ka)\na: f()',
        [
            ['ana', 'a: f(||', '{ ka: 1, kb: 2 }'],
            ['ben', '{ |ka: 1, |', ''],
        ],
        {
            ana: 'const f = (o) => $saw(o.ka)\na: f()',
            ben: 'const f = (o) => $saw(o.ka)\na: f({ kb: 2 })',
        },
    ],
    [
        'that someone types into another before one goes on',
        "a: $saw('c', { pw: 2, sync: 3 })",
        [
            ['ann', '||sync', 'f'],
            ['bob', 'pw: 2||', ', tune: 5'],
            ['ann', 'f||sync', 'm: 1, '],
            ['cy', 'sync: |3|', '7'],
        ],
        {
            ann: "a: $saw('c', { pw: 2, fm: 1, sync: 3 })",
            bob: "a: $saw('c', { pw: 2, tune: 5, sync: 3 })",
            cy: "a: $saw('c', { pw: 2, sync: 7 })",
        },
    ],
    [
        'in a list that someone types into another before one goes on',
        'a: $mix([1, 2, 3])',
        [
            ['ann', '||2', '5'],
            ['bob', '1||', ', 9'],
            ['ann', '5||2', ', '],
            ['cy', ', |2|', '7'],
        ],
        {
            ann: 'a: $mix([1, 5, 2, 3])',
            bob: 'a: $mix([1, 9, 2, 3])',
            cy: 'a: $mix([1, 7, 3])',
        },
    ],
    [
        'that lose the comma before them',
        'b: $mix([5, 6])',
        [
            ['ben', '5||', ', 11'],
            ['ana', '5|, |11', ''],
        ],
        { ben: 'b: $mix([5, 11, 6])', ana: 'b: $mix([5, 6])' },
    ],
    [
        'that are last and lose the comma before them',
        'b: $mix([5, 6])',
        [
            ['ben', '6||', ', 11'],
            ['ana', '6|, |11', ''],
        ],
        { ben: 'b: $mix([5, 6])', ana: 'b: $mix([5, 611])' },
    ],
    [
        'put where a comma is all that is left of one',
        'a: $arp([\n    1,\n    2,\n    3,\n])\nb: $noise()',
        [
            ['ann', '    |1|,', ''],
            ['bob', '    ||3', '12'],
            ['ann', '    ||,\n    2', '11'],
        ],
        {
            ann: 'a: $arp([\n    11,\n    2,\n    3,\n])\nb: $noise()',
            bob: 'a: $arp([\n    1,\n    2,\n    123,\n])\nb: $noise()',
        },
    ],
    [
        'put after one that ends in a block comment',
        'a: $mix([1, 2])',
        [
            ['ann', '2||]', ', 3 /* low */'],
            ['bob', 'low */||', ', 4'],
        ],
        {
            ann: 'a: $mix([1, 2, 3 /* low */])',
            bob: 'a: $mix([1, 2, 4])',
        },
    ],
    [
        'that end in a type or in `!`, put before a negative number',
        "a: $mix([$saw('c'), -2])",
        [
            ['ann', '||-2', '5, '],
            ['bob', '5||', ', x as Array<number>, y!'],
        ],
        {
            ann: "a: $mix([$saw('c'), 5, -2])",
            bob: "a: $mix([$saw('c'), x as Array<number>, y!, -2])",
        },
    ],
    [
        'changed in a list where someone has typed only a comma',
        "a: $mix([$saw('a'), 2, 3])",
        [
            ['ann', "|'a'|", "'b'"],
            ['ann', "'b')||", ','],
            ['bob', '|3|', '4'],
        ],
        {
            bob: "a: $mix([$saw('a'), 2, 4])",
        },
    ],
    [
        'of `$arrange` that a new one moves along',
        "a: $arrange([1, $saw('c')], [2, $sine('d')])",
        [
            ['cy', "'c')], ||", "[4, $tri('e')], "],
            ['ana', "'|d|'", 'g'],
        ],
        {
            ana: "a: $arrange([1, $saw('c')], [2, $sine('g')])",
            cy: "a: $arrange([1, $saw('c')], [4, $tri('e')], [2, $sine('d')])",
        },
    ],
    [
        'typed again between two that others added',
        "x: $saw('c', { gate: 1, pw: 2 })",
        [
            ['bob', '||pw', 'fm: 3, '],
            ['cy', 'fm: 3||', ', shape: 4'],
            ['bob', '|gate: 1, |fm', ''],
            ['fred', '||shape', 'phase: 5, '],
            ['bob', '||shape', 'gate: 6, '],
        ],
        {
            bob: "x: $saw('c', { fm: 3, gate: 6, pw: 2 })",
            cy: "x: $saw('c', { gate: 1, shape: 4, pw: 2 })",
            fred: "x: $saw('c', { gate: 1, phase: 5, pw: 2 })",
        },
    ],
];

checkUpdates('entries', CASES);
