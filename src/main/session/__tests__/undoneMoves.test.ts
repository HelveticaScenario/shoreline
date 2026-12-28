/** Undoing one of two steps that wrote or deleted the same code, as a move does, where someone else changed it. */

import { check } from './heldCases';
import {
    ANN_UNDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
    type Undo,
} from './undoneSteps';

endEach();

const LPF = "x: $saw('c').lpf(800).amp(2)";
const MOVED = "x: $saw('c').amp(2).lpf(400)";
const TRACKS = "x: $saw('c')\ny: $noise()\nz: $sine('e')\n";
const MOVED_TRACK = "y: $noise()\nx: $saw('d')\nz: $sine('e')\n";

const CUT: Edit = ['ann', ')|.lpf(800)|', ''];
const PASTE: Edit = ['ann', 'amp(2)||', '.lpf(800)'];
const CHANGE: Edit = ['ben', '.lpf(|800|)', '400'];
const CUT_X: Edit = ['ann', "|x: $saw('c')\n|y", ''];
const PASTE_X: Edit = ['ann', '$noise()\n||', "x: $saw('c')\n"];
const CHANGE_X: Edit = ['ben', "'|c|'", 'd'];

const BENS = {
    ann: LPF,
    ben: MOVED,
    holds: { 'track:x::order': 'ben' },
    text: MOVED,
};
const BOTHS = { ann: null, annNeeds: ['ben'], ben: null, text: MOVED_TRACK };

check('undoing a move of a method that someone else changed', [
    [
        'leaves it theirs, with its move',
        LPF,
        [CUT, PASTE, CHANGE, ANN_UNDOES],
        BENS,
    ],
    [
        'leaves it theirs where it was pasted before it was cut',
        LPF,
        [PASTE, CUT, CHANGE, ANN_UNDOES],
        BENS,
    ],
    [
        'goes on to the edit before the move',
        LPF,
        [['ann', "'c'||", ', { gate: 1 }'], CUT, PASTE, CHANGE, ANN_UNDOES],
        BENS,
    ],
]);

check('undoing a move of a method that someone else changed back', [
    [
        'takes it back in as many steps as it was made in',
        LPF,
        [CUT, PASTE, CHANGE, BEN_UNDOES, ANN_UNDOES],
        { ann: "x: $saw('c').amp(2)", ben: LPF },
    ],
    [
        'takes all of it back',
        LPF,
        [CUT, PASTE, CHANGE, BEN_UNDOES, ANN_UNDOES, ANN_UNDOES],
        { ann: LPF, ben: LPF, holds: {}, text: LPF },
    ],
]);

const orders: readonly [string, readonly (Edit | Undo)[]][] = [
    ['cut and pasted', [CUT_X, PASTE_X]],
    ['pasted and cut', [PASTE_X, CUT_X]],
];

check('undoing a move of a track that someone else changed', [
    ...orders.map(
        ([what, move]) =>
            [
                `leaves one track, where it was ${what}`,
                TRACKS,
                [...move, CHANGE_X, ANN_UNDOES],
                BOTHS,
            ] as const,
    ),
]);

check(
    'undoing a deletion of code like some that someone else changed before it',
    [
        [
            'brings it back',
            "x: $saw('c')\ny: $sine('e').amp(2)\n",
            [
                ['ann', "$saw('c')||", '.amp(2)'],
                ['ben', "$saw('c').amp(|2|)", '7'],
                ['ann', "$sine('e')|.amp(2)|", ''],
                ANN_UNDOES,
            ],
            {
                ann: "x: $saw('c')\ny: $sine('e').amp(2)\n",
                ben: "x: $saw('c').amp(7)\ny: $sine('e').amp(2)\n",
                holds: { 'track:x::amp': 'ben' },
                text: "x: $saw('c').amp(7)\ny: $sine('e').amp(2)\n",
            },
        ],
    ],
);

check('undoing a value that someone else wrote again with more after it', [
    [
        'leaves what they added',
        'x: $mix([1])\n',
        [
            ['ann', '[|1|]', ''],
            ['ann', '[||]', '5'],
            ['ben', '[|5|]', '5, 7'],
            ANN_UNDOES,
        ],
        {
            ann: 'x: $mix([])\n',
            ben: 'x: $mix([1, 7])\n',
            text: 'x: $mix([7])\n',
        },
    ],
]);
