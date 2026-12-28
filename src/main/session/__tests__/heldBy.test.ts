import { describe, expect, it } from 'vitest';
import {
    ANN_REDOES,
    ANN_UNDOES,
    bare,
    begin,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
    type Undo,
} from './undoneSteps';

endEach();

/** What each performer's update plays, and what of the patch each one holds. */
interface Left {
    readonly ann: string | null;
    readonly ben: string | null;
    readonly holds?: Readonly<Record<string, string>>;
}

type Case = readonly [
    what: string,
    playing: string,
    steps: readonly (Edit | Undo)[],
    left: Left,
];

const left = () => {
    const playsOf = (who: string) => {
        const { needs, problems, source } = sim.preview(who);
        const isReady = needs.length === 0 && problems.length === 0;
        return isReady && source !== null ? bare(source) : null;
    };
    return {
        ann: playsOf('ann'),
        ben: playsOf('ben'),
        holds: sim.claimOwners(),
    };
};

function check(what: string, cases: readonly Case[]): void {
    describe.each([
        ['typed', true],
        ['pasted', false],
    ])(`${what}, %s`, (_, isTyped) => {
        it.each(cases)('%s', async (_what, playing, steps, expected) => {
            await begin(playing);
            // Each step is one to undo.
            for (const step of steps) {
                sim.peer(step[0]).undo.stopCapturing();
                makeAll([step], isTyped);
            }
            const { ann, ben, holds } = expected;
            expect(left()).toMatchObject({
                ann: ann && bare(ann),
                ben: ben && bare(ben),
                ...(holds && { holds }),
            });
        });
    });
}

const SAW = "x: $saw('c', { gate: 1, pw: 2 })";
const PW_FIRST = "x: $saw('c', { pw: 2, gate: 1 })";
/** Ann puts `gate` last. */
const ANN_MOVES: readonly Edit[] = [
    ['ann', '|gate: 1, |', ''],
    ['ann', 'pw: 2||', ', gate: 1'],
];

check('an option that someone moved', [
    ['is theirs', SAW, ANN_MOVES, { ann: PW_FIRST, ben: SAW }],
    [
        'is as a whole of whoever then changes it',
        SAW,
        [...ANN_MOVES, ['ben', 'gate: |1|', '5']],
        { ann: SAW, ben: "x: $saw('c', { pw: 2, gate: 5 })" },
    ],
    [
        'is as a whole of whoever then deletes it',
        SAW,
        [...ANN_MOVES, ['ben', '|, gate: 1|', '']],
        { ann: SAW, ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'is theirs again once whoever changed it undoes that',
        SAW,
        [...ANN_MOVES, ['ben', 'gate: |1|', '5'], BEN_UNDOES],
        { ann: PW_FIRST, ben: SAW },
    ],
    [
        'with another value is as a whole of whoever then deletes it',
        SAW,
        [
            ['ann', 'gate: |1|', '11'],
            ['ben', '||gate', 'fm: 12, '],
            ['ann', '|gate: 11, |', ''],
            ['ann', '||fm', 'gate: 11, '],
            ['ben', '|gate: 11, |', ''],
        ],
        { ann: SAW, ben: "x: $saw('c', { fm: 12, pw: 2 })" },
    ],
    [
        'is still theirs once they change the one beside it',
        "x: $saw('c', {})",
        [
            ['ben', '{||}', ' fm: 1, gate: 2, pw: 3 '],
            ['ann', '|fm: 1, |', ''],
            ['ann', 'gate: 2||', ', fm: 1'],
            ['ann', 'gate: |2|', '5'],
        ],
        {
            ann: "x: $saw('c', { gate: 5, fm: 1 })",
            ben: "x: $saw('c', { pw: 3 })",
        },
    ],
    [
        'is of whoever wrote it once it is back where that was',
        SAW,
        [
            ['ben', '||gate', 'fm: 3, '],
            ['ann', '|fm: 3, |', ''],
            ['ann', 'gate: 1||', ', fm: 3'],
            ['ann', '|, fm: 3|', ''],
            ['ann', '||gate', 'fm: 3, '],
        ],
        { ann: SAW, ben: "x: $saw('c', { fm: 3, gate: 1, pw: 2 })" },
    ],
]);

const NEW = "x: $saw('c')\ny: $noise()\n";
const WITH_AMP = "x: $saw('c')\ny: $noise().amp(1)\n";

check('a new track', [
    [
        'is of whoever added to it last',
        "x: $saw('c')\n",
        [
            ['ann', "'c')\n||", 'y: $noise()\n'],
            ['ben', '$noise()||', '.amp(1)'],
        ],
        { ann: "x: $saw('c')\n", ben: WITH_AMP, holds: { 'track:y': 'ben' } },
    ],
    [
        'is of who began it once whoever added to it undoes that',
        "x: $saw('c')\n",
        [
            ['ann', "'c')\n||", 'y: $noise()\n'],
            ['ben', '$noise()||', '.amp(1)'],
            BEN_UNDOES,
        ],
        { ann: NEW, ben: "x: $saw('c')\n", holds: { 'track:y': 'ann' } },
    ],
    [
        'stays with whoever changed it since, when someone undoes',
        "x: $saw('c')\n",
        [
            ['host', "'c')\n||", 'y: $noise()\n'],
            ['ben', '$noise()||', '.amp(1)'],
            ['ann', 'y: $noise|()|', '(2)'],
            BEN_UNDOES,
        ],
        {
            ann: "x: $saw('c')\ny: $noise(2)\n",
            ben: "x: $saw('c')\n",
            holds: { 'track:y': 'ann' },
        },
    ],
    [
        'is not taken by space typed in it',
        "x: $saw('c')\n",
        [
            ['ann', "'c')\n||", 'y: $noise().amp(1)\n'],
            ['ben', '$noise()||', '\n    '],
        ],
        { ann: WITH_AMP, ben: "x: $saw('c')\n", holds: { 'track:y': 'ann' } },
    ],
    [
        'is taken by space typed in one of its names',
        "x: $saw('c')\n",
        [
            ['ann', "'c')\n||", "y: $saw('c d')\n"],
            ['ben', "'c| |d'", '  '],
        ],
        {
            ann: "x: $saw('c')\n",
            ben: "x: $saw('c')\ny: $saw('c  d')\n",
            holds: { 'track:y': 'ben' },
        },
    ],
]);

check('options that someone deleted and brings back', [
    [
        'leave one that someone else wrote there theirs',
        SAW,
        [
            ['ann', "'c'|, { gate: 1, pw: 2 }|", ''],
            ['ben', "'c'||", ', { fm: 4 }'],
            ANN_UNDOES,
        ],
        {
            ann: SAW,
            ben: "x: $saw('c', { fm: 4, gate: 1, pw: 2 })",
            holds: { 'track:x::saw.fm': 'ben' },
        },
    ],
    [
        'have the value that someone else had given one',
        SAW,
        [
            ['ben', 'pw: |2|', '11'],
            ['ann', '|, pw: 11|', ''],
            ['host', 'gate: 1||', ', fm: 12'],
            ANN_UNDOES,
        ],
        {
            ann: SAW,
            ben: "x: $saw('c', { gate: 1, pw: 11 })",
            holds: { 'track:x::saw.fm': 'host', 'track:x::saw.pw': 'ben' },
        },
    ],
    [
        'are nobody’s once anyone has them as they play',
        SAW,
        [
            ...ANN_MOVES,
            ['ben', '|, gate: 1|', ''],
            ['host', '{ ||pw', 'gate: 1, '],
        ],
        { ann: SAW, ben: SAW, holds: {} },
    ],
]);

check('an edit in someone else’s new option', [
    [
        'is made again by redoing it',
        "x: $saw('c')",
        [
            ['ben', "'c'||", ', { gate: 1 }'],
            ['ann', 'gate: |1|', '5'],
            ANN_UNDOES,
            ANN_REDOES,
        ],
        {
            ann: "x: $saw('c', { gate: 5 })",
            ben: "x: $saw('c')",
            holds: { 'track:x::saw.gate': 'ann' },
        },
    ],
]);

/** Ben's code goes past what he deleted before Ann took it, and both undo. */
const backBeside = (
    what: string,
    playing: string,
    [place, added]: readonly [place: string, added: string],
    deleted: string,
    ben: string,
): Case => [
    `is Ben’s: ${what}`,
    playing,
    [
        ['ben', place, added],
        ['ben', `|${deleted}|`, ''],
        ['ann', `|${added}|`, ''],
        BEN_UNDOES,
        ANN_UNDOES,
    ],
    { ann: playing, ben },
];

check('code brought back at the other end of code that is back too', [
    backBeside(
        'an option',
        SAW,
        ['||pw', 'fm: 12, '],
        'gate: 1, ',
        "x: $saw('c', { gate: 1, fm: 12, pw: 2 })",
    ),
    backBeside(
        'the last option',
        SAW,
        ['pw: 2||', ', fm: 12'],
        ', pw: 2',
        "x: $saw('c', { gate: 1, pw: 2, fm: 12 })",
    ),
    backBeside(
        'an option on a line of its own',
        "x: $saw('c', {\n    gate: 1,\n    pw: 2,\n})",
        ['||pw', 'fm: 12, '],
        'gate: 1,\n    ',
        "x: $saw('c', { gate: 1, fm: 12, pw: 2 })",
    ),
    backBeside(
        'a method',
        "x: $saw('c').lpf(1)",
        ['lpf(1)||', '.hpf(2)'],
        '.lpf(1)',
        "x: $saw('c').lpf(1).hpf(2)",
    ),
    backBeside(
        'a list entry',
        "x: $mix([$saw('c'), $noise()])",
        ['||$noise', "$sine('e'), "],
        "$saw('c'), ",
        "x: $mix([$saw('c'), $sine('e'), $noise()])",
    ),
    backBeside(
        'a track',
        "x: $saw('c')\ny: $noise()\n",
        ['$noise()\n||', "z: $sine('e')\n"],
        'y: $noise()\n',
        "x: $saw('c')\ny: $noise()\nz: $sine('e')\n",
    ),
    [
        'is Ann’s where only what they wrote alike in another track was Ben’s',
        "x: $saw('c')\ny: $noise()",
        [
            ['ben', "$saw('c')||", '.lpf(1)'],
            ['ann', '|.lpf(1)|', ''],
            ['ann', '$noise()||', '.lpf(1)'],
            ['ann', '$noise()|.lpf(1)|', ''],
            ['ben', "$saw('|c|", 'd'],
            ANN_UNDOES,
        ],
        {
            ann: "x: $saw('c')\ny: $noise().lpf(1)",
            ben: "x: $saw('d')\ny: $noise()",
        },
    ],
]);

check('empty options', [
    [
        'of a module that plays are nobody’s',
        "x: $saw('c')",
        [['ann', "'c'||", ', {}']],
        { ann: "x: $saw('c')", ben: "x: $saw('c')", holds: {} },
    ],
    [
        'are nobody’s to delete',
        "x: $saw('c', {})",
        [['ann', "'c'|, {}|", '']],
        { ann: "x: $saw('c')", ben: "x: $saw('c')", holds: {} },
    ],
    [
        'of a function of the patch are an edit',
        "const f = (o) => $saw('c')\nx: f()",
        [['ann', 'x: f(||', '{}']],
        {
            ann: "const f = (o) => $saw('c')\nx: f({})",
            ben: "const f = (o) => $saw('c')\nx: f()",
            holds: { 'track:x::f.0': 'ann' },
        },
    ],
]);

const TWO: readonly Edit[] = [
    ['ann', "'c'||", ', { gate: 1 }'],
    ['ben', 'gate: 1||', ', pw: 2'],
];

check('one brace deleted around options of someone else', [
    [
        'leaves their update as it was, with the option after it',
        "x: $saw('c')",
        [...TWO, ['ann', "'c', |{ gate: 1, |", '']],
        { ann: null, ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'leaves their update as it was, with nothing else',
        "x: $saw('c')",
        [...TWO, ['ann', 'pw: 2| }|', '']],
        { ann: null, ben: "x: $saw('c', { pw: 2 })" },
    ],
    [
        'is no more once it is typed again',
        "x: $saw('c')",
        [...TWO, ['ann', 'pw: 2| }|', ''], ['ann', 'pw: 2||', ' }']],
        { ann: "x: $saw('c', { gate: 1 })", ben: "x: $saw('c', { pw: 2 })" },
    ],
]);
