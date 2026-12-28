/** Whose code is after an undo: whoever had it when the edit that is undone was made. */

import { check } from './heldCases';
import { ANN_UNDOES, BEN_UNDOES, type Edit, endEach } from './undoneSteps';

endEach();

const LIST = "x: $mix([$noise(), $saw('c')])";
const TRACK = 'y: $noise()\n';
const WITH_Z = "y: $noise()\nz: $sine('e')\n";
const LPF = "x: $saw('c').lpf(1)";

check('code that someone deleted and brings back', [
    [
        'is theirs where it reads as what someone else had there once',
        "x: $mix([$saw('c'), $sine('e')])\ny: $tri('a')",
        [
            ['ann', "$saw('c')||", ', $noise()'],
            ['ben', '|, $noise()|', ''],
            ['ben', "$sine('e')||", ', $noise()'],
            ['ben', '|, $noise()|', ''],
            ['ann', "'|a|'", 'b'],
            BEN_UNDOES,
        ],
        {
            ann: "x: $mix([$saw('c'), $sine('e')])\ny: $tri('b')",
            ben: "x: $mix([$saw('c'), $sine('e'), $noise()])\ny: $tri('a')",
            holds: { 'track:x::mix.inputs.2': 'ben', 'track:y::tri.0': 'ann' },
        },
    ],
    [
        'is theirs beside a playing entry like it that someone replaced',
        LIST,
        [
            ['ben', '$noise()||', ', $noise()'],
            ['ben', '$noise()|, $noise()|', ''],
            ['ann', '[|$noise()|', "$sine('a')"],
            BEN_UNDOES,
        ],
        {
            ann: "x: $mix([$sine('a'), $saw('c')])",
            ben: "x: $mix([$noise(), $noise(), $saw('c')])",
        },
    ],
    [
        'is theirs beside a playing method like it that someone replaced',
        LPF,
        [
            ['ben', 'lpf(1)||', '.lpf(1)'],
            ['ben', '.lpf(1)|.lpf(1)|', ''],
            ['ann', '|.lpf(1)|', '.hpf(2)'],
            BEN_UNDOES,
        ],
        {
            ann: "x: $saw('c').hpf(2)",
            ben: "x: $saw('c').lpf(1).lpf(1)",
        },
    ],
    [
        'is theirs once someone else has it as they wrote it',
        "x: $saw('c')\ny: $noise()",
        [
            ['ben', "'c'||", ', { phase: 2 }'],
            ['ann', '|2|', '1'],
            ['ann', '|1|', '2'],
            ['ben', '$noise()||', '.amp(5)'],
            ANN_UNDOES,
        ],
        {
            ann: "x: $saw('c', { phase: 1 })\ny: $noise()",
            ben: "x: $saw('c')\ny: $noise().amp(5)",
            holds: { 'track:x::saw.phase': 'ann', 'track:y::amp': 'ben' },
        },
    ],
]);

const Z: Edit = ['ben', '$noise()\n||', "z: $sine('e')\n"];

check('a new track once all that others did to it is undone', [
    [
        'is whoever wrote it’s, who undid an option of theirs first',
        TRACK,
        [
            Z,
            ['ben', "$sine('e'||", ', { pw: 9 }'],
            ['ann', "'|e|'", 'g'],
            BEN_UNDOES,
            ANN_UNDOES,
        ],
        { ann: TRACK, ben: WITH_Z, holds: { 'track:z': 'ben' } },
    ],
    [
        'is whoever wrote it’s, where someone took out a method and undid that',
        TRACK,
        [
            Z,
            ['ann', "$sine('e')||", '.lpf(5)'],
            ['ben', '|.lpf(5)|', ''],
            BEN_UNDOES,
            ANN_UNDOES,
        ],
        { ann: TRACK, ben: WITH_Z, holds: { 'track:z': 'ben' } },
    ],
]);

check('someone’s value in code that is put back beside it', [
    [
        'is theirs in a method, once that is no more in place of another',
        LPF,
        [
            ['ben', 'lpf(1)||', '.amp(11)'],
            ['ben', '|.lpf(1)|', ''],
            ['ann', '|11|', '13'],
            BEN_UNDOES,
            ANN_UNDOES,
        ],
        {
            ann: LPF,
            ben: "x: $saw('c').lpf(1).amp(11)",
            holds: { 'track:x::amp': 'ben' },
        },
    ],
    [
        'is theirs in another module than they wrote it in',
        "x: $saw('c', { fm: 1 })",
        [['ann', '$|saw|', 'sine'], ['ben', 'fm: |1|', '4'], ANN_UNDOES],
        {
            ann: "x: $saw('c', { fm: 1 })",
            ben: "x: $saw('c', { fm: 4 })",
            holds: { 'track:x::saw.fm': 'ben' },
        },
    ],
]);
