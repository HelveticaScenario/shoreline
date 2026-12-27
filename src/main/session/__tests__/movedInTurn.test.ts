/**
 * What someone moved is that and nothing else: the others change, add and delete
 * what is beside it, and what they do is theirs.
 */

import { checkUpdates } from './typedCases';

checkUpdates('in a list with an entry that someone moved', [
    [
        'another section of a song is changed',
        "a: $arrange([1, $saw('c2')], [2, $noise()], [4, $sine('e4')])",
        [
            ['ann', "|, [4, $sine('e4')]|", ''],
            ['ann', '||, [2', ", [4, $sine('e4')]"],
            ['bob', '[|1|,', '3'],
        ],
        {
            ann: "a: $arrange([1, $saw('c2')], [4, $sine('e4')], [2, $noise()])",
            bob: "a: $arrange([3, $saw('c2')], [2, $noise()], [4, $sine('e4')])",
        },
    ],
    [
        'a section is added after the one that it went past',
        'a: $arrange(\n    [1, $saw(1)],\n    [2, $noise()],\n    [4, $sine(4)],\n)',
        [
            ['ann', -1, '    [4, $sine(4)],'],
            ['bob', '[2, $noise()],||', '\n    [8, $tri(8)],'],
        ],
        {
            ann: 'a: $arrange([1, $saw(1)], [4, $sine(4)], [2, $noise()],)',
            bob: 'a: $arrange([1, $saw(1)], [2, $noise()], [4, $sine(4)], [8, $tri(8)],)',
        },
    ],
    [
        'the first section is deleted and another changed',
        "a: $arrange([1, $saw('c2')], [2, $sine('e4')], [4, $noise()])",
        [
            ['ann', '|, [4, $noise()]|', ''],
            ['ann', '$arrange(||', '[4, $noise()], '],
            ['ann', '|e4|', 'e5'],
            ['bob', "|[1, $saw('c2')], |", ''],
        ],
        {
            ann: "a: $arrange([4, $noise()], [1, $saw('c2')], [2, $sine('e5')])",
            bob: "a: $arrange([2, $sine('e4')], [4, $noise()])",
        },
    ],
    [
        'the first pair is deleted and another changed',
        "a: $mix([[$saw('c2'), 2], [$sine('e4'), 3], [$noise(), 4]])",
        [
            ['ann', '|, [$noise(), 4]|', ''],
            ['ann', '$mix([||', '[$noise(), 4], '],
            ['ann', '|e4|', 'e5'],
            ['bob', "|[$saw('c2'), 2], |", ''],
        ],
        {
            ann: "a: $mix([[$noise(), 4], [$saw('c2'), 2], [$sine('e5'), 3]])",
            bob: "a: $mix([[$sine('e4'), 3], [$noise(), 4]])",
        },
    ],
    [
        'the note between two is deleted',
        'a: $arp([0, 3, 7])',
        [
            ['ann', '|, 7|', ''],
            ['ann', '[||', '7, '],
            ['ann', '0, |3|', '5'],
            ['bob', '7, |0, |', ''],
        ],
        { ann: 'a: $arp([7, 0, 5])', bob: 'a: $arp([3, 7])' },
    ],
    [
        'one of two equal notes is deleted',
        'a: $arp([1, 1, 2, 3])',
        [
            ['ann', '[|1, |', ''],
            ['ann', '2||', ', 1'],
            ['ann', '1, |3|]', '5'],
            ['bob', '[|1, |', ''],
        ],
        { ann: 'a: $arp([1, 2, 1, 5])', bob: 'a: $arp([1, 2, 3])' },
    ],
    [
        'the moved one is changed',
        "a: $mix([$saw('c2'), $sine('e4'), $noise()])",
        [
            ['ann', "|$saw('c2'), |", ''],
            ['ann', '$noise()||', ", $saw('c2')"],
            ['bob', '|c2|', 'd2'],
        ],
        { ann: 'needs bob', bob: 'needs ann' },
    ],
]);

checkUpdates('beside what someone moved', [
    [
        'the track that it went past is deleted',
        "a: $saw('c2')\nb: $sine('e4')\nd: $noise()",
        [
            ['ann', 1, "a: $saw('c2')"],
            ['bob', "|b: $sine('e4')\n|", ''],
        ],
        {
            ann: "b: $sine('e4')\na: $saw('c2')\nd: $noise()",
            bob: "a: $saw('c2')\nd: $noise()",
        },
    ],
    [
        'the moved track is deleted',
        "a: $saw('c2')\nb: $sine('e4')\nd: $noise()",
        [
            ['ann', 1, "a: $saw('c2')"],
            ['bob', "|a: $saw('c2')\n|", ''],
        ],
        {
            ann: "b: $sine('e4')\na: $saw('c2')\nd: $noise()",
            bob: "b: $sine('e4')\nd: $noise()",
        },
    ],
    [
        'they add an entry, and the one that it went past is deleted',
        'a: $mix([\n    $saw(1),\n    $sine(2),\n])',
        [
            ['ann', 1, '    $saw(1),'],
            ['ann', '$saw(1),||', '\n    $noise(9),'],
            ['bob', '|    $sine(2),\n|', ''],
        ],
        {
            ann: 'a: $mix([$sine(2), $saw(1), $noise(9),])',
            bob: 'a: $mix([$saw(1),])',
        },
    ],
    [
        'they add a method, and the one that it went past is deleted',
        "a: $saw('c2')\n    .lpf(800)\n    .amp(3)",
        [
            ['ann', 1, '    .lpf(800)'],
            ['ann', '.lpf(800)||', '\n    .fold(9)'],
            ['bob', '|    .amp(3)\n|', ''],
        ],
        {
            ann: "a: $saw('c2').lpf(800).amp(3).fold(9)",
            bob: "a: $saw('c2').lpf(800)",
        },
    ],
    [
        'the method that it went past is deleted, and they add one',
        "a: $saw('c2')\n    .lpf(800)\n    .amp(3)",
        [
            ['ann', 1, '    .lpf(800)'],
            ['bob', '|    .amp(3)\n|', ''],
            ['ann', '.lpf(800)||', '\n    .fold(9)'],
        ],
        {
            ann: "a: $saw('c2').lpf(800).fold(9).amp(3)",
            bob: "a: $saw('c2').lpf(800)",
        },
    ],
    [
        'the method that it went past is changed, and they delete it',
        "a: $saw('c2').hpf(200).pan(1)",
        [
            ['ann', '|.pan(1)|', ''],
            ['ann', '||.hpf', '.pan(1)'],
            ['bob', '.|hpf|', 'bpf'],
            ['ann', '|.pan(1)|', ''],
        ],
        {
            ann: "a: $saw('c2').hpf(200)",
            bob: "a: $saw('c2').pan(1).bpf(200)",
        },
    ],
]);

checkUpdates('to change what someone moved or renamed asks for the rest', [
    [
        'with a comment that they wrote above it',
        "c: $pulse('g3')\nd: $noise()",
        [
            ['ann', '||c:', '// warm\n'],
            ['ann', '|c|:', 'pad'],
            ['bob', '|g3|', 'g4'],
        ],
        { ann: 'needs bob', bob: 'needs ann' },
    ],
    [
        'with a comment that they wrote with its name',
        "c: $pulse('g3')\nd: $noise()",
        [
            ['ann', '|c|:', '// warm\npad'],
            ['bob', '|g3|', 'g4'],
        ],
        { ann: 'needs bob', bob: 'needs ann' },
    ],
    [
        'once they changed it where they put it',
        "a: $mix([$saw('c2'), $sine('e4')])",
        [
            ['ann', "|, $sine('e4')|", ''],
            ['ann', '[||', "$sine('e4'), "],
            ['ann', '|e4|', 'f4'],
            ['bob', '|f4|', 'g4'],
        ],
        { ann: 'needs bob', bob: 'needs ann' },
    ],
]);
