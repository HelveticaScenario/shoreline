/** Whose code is after an undo: whoever had it when the edit that is undone was made. */

import { check } from './heldCases';
import {
    ANN_UNDOES,
    BEN_REDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
    type Undo,
} from './undoneSteps';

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

const MIX = "x: $mix([$saw('c'), $sine('e', { pw: 1 })])\n";
const TWO = "x: $saw('c')\ny: $noise().amp(3)\n";

check('all that others had in code that someone deleted and brings back', [
    [
        'is theirs beside what someone added where it was',
        MIX,
        [
            ['ann', "'|e|'", 'g'],
            ['ann', 'pw: |1|', '7'],
            ['ben', "|, $sine('g', { pw: 7 })|", ''],
            ['host', "$saw('c')||", ', $noise()'],
            BEN_UNDOES,
        ],
        {
            ann: "x: $mix([$saw('c'), $sine('g', { pw: 7 })])",
            ben: MIX,
            holds: {
                'track:x::mix.inputs.1': 'host',
                'track:x::mix.inputs.2/sine.freq': 'ann',
                'track:x::mix.inputs.2/sine.pw': 'ann',
            },
            text: "x: $mix([$saw('c'), $noise(), $sine('g', { pw: 7 })])",
        },
    ],
    [
        'is theirs in a track that is past one someone added',
        TWO,
        [
            ['ann', 'amp(|3|)', '11'],
            ['ben', '|y: $noise().amp(11)\n|', ''],
            ['host', "$saw('c')\n||", "d: $sine('e')\n"],
            BEN_UNDOES,
        ],
        {
            ann: "x: $saw('c')\ny: $noise().amp(11)",
            ben: TWO,
            holds: { 'track:d': 'host', 'track:y::amp.factor': 'ann' },
        },
    ],
    [
        'is theirs beside a method of the one who deleted it',
        "x: $saw('c').lpf(1)\ny: $noise().amp(3)\n",
        [
            ['ann', 'lpf(|1|)', '12'],
            ['host', "$saw('c')||", '.hpf(5)'],
            ['host', "|x: $saw('c').hpf(5).lpf(12)\n|", ''],
            ['ann', 'amp(|3|)', '4'],
            ['host', 'undo'],
        ],
        {
            ann: "x: $saw('c').lpf(12)\ny: $noise().amp(4)",
            ben: "x: $saw('c').lpf(1)\ny: $noise().amp(3)",
            holds: {
                'track:x::hpf': 'host',
                'track:x::lpf.cutoff': 'ann',
                'track:y::amp.factor': 'ann',
            },
        },
    ],
]);

const GATE = "x: $saw('c', { gate: 1 })\n";
const PW_BESIDE: readonly (Edit | Undo)[] = [
    ['ben', 'gate: |1|', '5'],
    ['ben', 'gate: 5||', ', pw: 6'],
    ['host', '|gate: 5, |', ''],
    ['host', 'undo'],
    BEN_UNDOES,
];

check('an option that someone else deleted and brought back', [
    [
        'is as it was for whoever undoes the one after it',
        GATE,
        PW_BESIDE,
        {
            ann: GATE,
            ben: "x: $saw('c', { gate: 5 })\n",
            holds: { 'track:x::saw.gate': 'ben' },
            text: "x: $saw('c', { gate: 5 })\n",
        },
    ],
    [
        'is what it was before whoever wrote it did, once they undo both',
        GATE,
        [...PW_BESIDE, BEN_UNDOES],
        { ann: GATE, ben: GATE, holds: {}, text: GATE },
    ],
    [
        'is there with the one after it once that is redone',
        GATE,
        [...PW_BESIDE, BEN_REDOES],
        {
            ann: GATE,
            ben: "x: $saw('c', { gate: 5, pw: 6 })\n",
            text: "x: $saw('c', { gate: 5, pw: 6 })\n",
        },
    ],
]);

const TWO_LINES = "x: $saw('c')\ny: $noise()\n";
const BEN_DELETES: Edit = ['ben', '|y: $noise()\n|', ''];
const ANN_DELETES: Edit = ['ann', "|x: $saw('c')\n|", ''];
const HOLDS_X = {
    ann: 'y: $noise()\n',
    ben: TWO_LINES,
    holds: { 'track:x::delete': 'ann' },
    text: 'y: $noise()\n',
};

check('a track that someone deletes, as someone else does the only other one', [
    [
        'is still theirs once the other one is undone',
        TWO_LINES,
        [BEN_DELETES, ANN_DELETES, BEN_UNDOES],
        HOLDS_X,
    ],
    [
        'is still theirs where they deleted it first',
        TWO_LINES,
        [ANN_DELETES, BEN_DELETES, BEN_UNDOES],
        HOLDS_X,
    ],
]);
