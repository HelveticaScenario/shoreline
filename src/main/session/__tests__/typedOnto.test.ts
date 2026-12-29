import { type Case, checkUpdates } from './typedCases';

const CASES: readonly Case[] = [
    [
        'a method on it',
        "a: $mix([$saw('c')])",
        [
            ['ann', '||])', ", $sine('d')"],
            ['bob', "'d')||", '.lpf(300)'],
        ],
        {
            ann: "a: $mix([$saw('c')])",
            bob: "a: $mix([$saw('c'), $sine('d').lpf(300)])",
        },
    ],
    [
        'a sum of it',
        "a: $mix([$saw('c'), 5])",
        [
            ['ann', '5||', ', 7'],
            ['bob', '7||', ' + 1'],
        ],
        {
            ann: "a: $mix([$saw('c'), 5])",
            bob: "a: $mix([$saw('c'), 5, 7 + 1])",
        },
    ],
    [
        'a product of it',
        "a: $saw('c', { pw: 1 })",
        [
            ['ann', '1||', ', fm: 77'],
            ['bob', '77||', ' * 0.5'],
        ],
        {
            ann: "a: $saw('c', { pw: 1 })",
            bob: "a: $saw('c', { pw: 1, fm: 77 * 0.5 })",
        },
    ],
    [
        'code before it',
        'a: $mix([5])',
        [
            ['ann', '||5', '7, '],
            ['bob', '||7', '2 * '],
        ],
        {
            ann: 'a: $mix([5])',
            bob: 'a: $mix([2 * 7, 5])',
        },
    ],
    [
        'a sign before it',
        'a: $mix([5])',
        [
            ['ann', '||5', '7, '],
            ['bob', '||7', '-'],
        ],
        {
            ann: 'a: $mix([5])',
            bob: 'a: $mix([-7, 5])',
        },
    ],
    [
        'a method on a new argument',
        "a: $saw('c')",
        [
            ['ann', "'c'||", ", $sine('d')"],
            ['bob', "'d')||", '.lpf(300)'],
        ],
        {
            ann: "a: $saw('c')",
            bob: "a: $saw('c', $sine('d').lpf(300))",
        },
    ],
    [
        'a digit, with a comment on its line',
        "x: $saw('c')",
        [
            ['ben', "'c'||", ', 5, // five\n 6'],
            ['ann', '5||', '.2'],
        ],
        {
            ann: "x: $saw('c', 5.2, // five\n)",
        },
    ],
    [
        'a use of the name that it binds, which another track binds too',
        "a: $saw(seq := $`c e`)\nb: $saw('d')",
        [
            ['ann', "$saw(|'d'|)", 'seq := $`d f`'],
            ['bob', 'd f`)||', '.adsr(seq._gate)'],
        ],
        {
            ann: 'a: $saw(seq := $`c e`)\nb: $saw(seq := $`d f`)',
            bob: 'needs ann',
        },
    ],
    [
        'a digit before a value, where someone else took one out with its comma',
        'a: $arp([1, 2, 3])',
        [
            ['ann', '[1||', ', 11'],
            ['bob', '|11, |', ''],
            ['ann', '1, ||2', '1'],
        ],
        { ann: 'a: $arp([1, 12, 3])', bob: 'a: $arp([1, 2, 3])' },
    ],
    [
        'a digit before a value, where someone else deleted a new one',
        'a: $arp([1, 2, 3])',
        [
            ['ann', '[1||', ', 11'],
            ['bob', '|, 11|', ''],
            ['ann', '1, ||2', '1'],
        ],
        { ann: 'a: $arp([1, 12, 3])', bob: 'a: $arp([1, 2, 3])' },
    ],
];

checkUpdates('what someone adds to a new entry of someone else', CASES);
