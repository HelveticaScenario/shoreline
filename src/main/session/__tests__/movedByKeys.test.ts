/** Code that is moved, by keys as by a paste, and that someone else changes there. */

import { check } from './heldCases';
import { type Edit, endEach } from './undoneSteps';

endEach();

const THREE = 'a: $saw(1)\nb: $sine(2)\nc: $noise(3)\n';
const MIX = "x: $mix([$saw('c'), $sine('e'), $noise()])";
const BEN_MOVES: readonly Edit[] = [
    ['ben', '|a: $saw(1)\n|', ''],
    ['ben', 'b: $sine(2)\n||', 'a: $saw(1)\n'],
];
const MOVED = 'b: $sine(2)\na: $saw(1)\nc: $noise(3)\n';

check('a track that someone else takes from where it was moved', [
    [
        'is where whoever moved it has it in their update',
        THREE,
        [...BEN_MOVES, ['host', '|a: $saw(1)\n|', '']],
        {
            ann: THREE,
            ben: MOVED,
            holds: { 'track:a::delete': 'host' },
            text: 'b: $sine(2)\nc: $noise(3)\n',
        },
    ],
    [
        'is where each has it that moved it',
        THREE,
        [
            ...BEN_MOVES,
            ['ann', '|a: $saw(1)\n|', ''],
            ['ann', '$noise(3)\n||', 'a: $saw(1)\n'],
        ],
        {
            ann: 'b: $sine(2)\nc: $noise(3)\na: $saw(1)\n',
            ben: MOVED,
        },
    ],
]);

check('an entry that is written in another place and then deleted', [
    [
        'is one move, whose halves need each other, once someone changes it there',
        MIX,
        [
            ['ann', "'|e|'", 'g'],
            ['ann', '$noise()||', ", $sine('g')"],
            ['ann', "$saw('c')|, $sine('g')|, $noise", ''],
            ['ben', "'|g|'", 'a'],
        ],
        {
            ann: null,
            annNeeds: ['ben'],
            ben: null,
            text: "x: $mix([$saw('c'), $noise(), $sine('a')])",
        },
    ],
]);

check('an entry added beside one that someone else moved', [
    [
        'is in an update without what they changed',
        'x: $mix([$saw(1), $sine(2), $noise(3)])',
        [
            ['host', '$saw(|1|)', '11'],
            ['host', '|$saw(11), |', ''],
            ['host', '$sine(2)||', ', $saw(11)'],
            ['host', '$sine(|2|)', '12'],
            ['ben', '||$saw(11)', '$tri(9), '],
        ],
        {
            ann: 'x: $mix([$saw(1), $sine(2), $noise(3)])',
            ben: 'x: $mix([$saw(1), $sine(2), $tri(9), $noise(3)])',
            text: 'x: $mix([$sine(12), $tri(9), $saw(11), $noise(3)])',
        },
    ],
]);

const TWO_TRACKS =
    "x: $saw('c', { gate: 1, pw: 2 })\ny: $sine('e', { fm: 3 })\n";

check('an option that was moved to another track', [
    [
        'is one edit of whoever changes it there',
        TWO_TRACKS,
        [
            ['ann', '{ |gate: 1, |', ''],
            ['ann', 'fm: 3||', ', gate: 1'],
            ['ben', 'gate: |1|', '5'],
        ],
        {
            ann: TWO_TRACKS,
            ben: "x: $saw('c', { pw: 2 })\ny: $sine('e', { fm: 3, gate: 5 })\n",
            holds: { 'track:x::saw.gate': 'ben', 'track:y::sine.gate': 'ben' },
        },
    ],
    [
        'is one edit of whoever moved it once that is undone',
        TWO_TRACKS,
        [
            ['ann', '{ |gate: 1, |', ''],
            ['ann', 'fm: 3||', ', gate: 1'],
            ['ben', 'gate: |1|', '5'],
            ['ben', 'undo'],
        ],
        {
            ann: "x: $saw('c', { pw: 2 })\ny: $sine('e', { fm: 3, gate: 1 })\n",
            ben: TWO_TRACKS,
            holds: { 'track:x::saw.gate': 'ann', 'track:y::sine.gate': 'ann' },
        },
    ],
]);
