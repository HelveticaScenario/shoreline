import { type Case, checkUpdates } from './typedCases';

const CASES: readonly Case[] = [
    [
        'leaves the comma of the entry after it',
        'a: $mix([1, -2])',
        [
            ['zed', '||-2', '5, '],
            ['bob', '5||', ', 6'],
            ['zed', '||-2', "$saw('e'"],
        ],
        {
            bob: 'a: $mix([1, 6, -2])',
            zed: 'refused',
        },
    ],
    [
        'leaves the comma of an entry further on, with a quote open',
        "a: $mix([$saw('c'), 2])",
        [
            ['ann', '2||]', ', 5'],
            ['bob', '||5', '4, '],
            ['zed', "$saw(|'c'|)", '$`c e'],
        ],
        {
            ann: "a: $mix([$saw('c'), 2, 5])",
            bob: "a: $mix([$saw('c'), 2, 4])",
            zed: 'refused',
        },
    ],
    [
        'leaves the comma of a negative number, with a quote open',
        "a: $mix([$saw('c'), -2])",
        [
            ['ann', '-2||]', ', 5'],
            ['bob', '||5', '-4, '],
            ['zed', "$saw(|'c'|)", '$`c e'],
        ],
        {
            bob: "a: $mix([$saw('c'), -2, -4])",
        },
    ],
    [
        'leaves the section after one that has no comma yet',
        "a: $arrange(\n    [1, $saw('c')],\n    [2, $sine('d')],\n)",
        [
            ['cy', "'c')],||", "\n    [4, $tri('e')]"],
            ['ana', "'|d|'", 'g'],
            ['cy', "'e')]||", ','],
        ],
        {
            ana: "a: $arrange([1, $saw('c')], [2, $sine('g')],)",
            cy: "a: $arrange([1, $saw('c')], [4, $tri('e')], [2, $sine('d')],)",
        },
    ],
    [
        'leaves the declaration below a label with nothing after it',
        "a: $saw('c')\nconst k = 1\nb: $sine(k)",
        [
            ['cy', "'c')||", '\nm: '],
            ['ana', 'k = |1|', '2'],
            ['cy', 'm: ||', '$noise()'],
        ],
        {
            ana: "a: $saw('c')\nconst k = 2\nb: $sine(k)",
            cy: "a: $saw('c')\nm: $noise()\nconst k = 1\nb: $sine(k)",
        },
    ],
    [
        'leaves a new declaration below such a label',
        "a: $saw('c')",
        [
            ['ben', "'c')||", '\nconst k = '],
            ['cy', "'c')||", '\nm: '],
            ['ben', 'k = ||', '$tri(1)'],
            ['cy', 'm: ||', '$noise()'],
        ],
        {
            ben: "a: $saw('c')\nconst k = $tri(1)",
            cy: "a: $saw('c')\nm: $noise()",
        },
    ],
    [
        'still belongs to its performer once a bracket in it is typed again',
        'x: $mix([1, 2])',
        [
            ['ben', '2||', ', $saw('],
            ['ann', '$saw|(|', ''],
            ['ann', '$saw||', '('],
        ],
        {
            ann: 'x: $mix([1, 2])',
            ben: 'refused',
        },
    ],
];

checkUpdates('code that does not parse', CASES);
