/**
 * The rules of the guide's chapter on sessions, each by the name it has there.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Case, check } from './heldCases';
import {
    ANN_REDOES,
    ANN_UNDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
} from './undoneSteps';

const SAW = "x: $saw('c', { shape: 1, fm: 0 })";
const TWO = `${SAW}\ny: $noise()`;
const NEW: Edit = ['ann', '$noise()||', "\nz: $sine('e')"];
const WITH_NEW = `${TWO}\nz: $sine('e')`;

const RULES: Readonly<Record<string, readonly Case[]>> = {
    'A new track or module is one piece until it first plays.': [
        [
            'is of whoever touched any of it last',
            TWO,
            [NEW, ['ben', "$sine('|e|'", 'g']],
            {
                ann: TWO,
                ben: `${TWO}\nz: $sine('g')`,
                holds: { 'track:z': 'ben' },
            },
        ],
        [
            'is of whoever touched any of a new module last',
            SAW,
            [
                ['ann', 'fm: |0|', "$sine('e')"],
                ['ben', "$sine('|e|'", 'g'],
            ],
            { ann: SAW, ben: "x: $saw('c', { shape: 1, fm: $sine('g') })" },
        ],
        [
            'is not taken by spacing it out',
            TWO,
            [NEW, ['ben', "$sine(||'e'", '  ']],
            { ann: WITH_NEW, ben: TWO, holds: { 'track:z': 'ann' } },
        ],
        [
            'is in pieces from then on',
            TWO,
            [
                NEW,
                ['ann', 'plays'],
                ['ann', "$sine('|e|'", 'g'],
                ['ben', "$sine('g')||", '.amp(1)'],
            ],
            {
                ann: `${TWO}\nz: $sine('g')`,
                ben: `${TWO}\nz: $sine('e').amp(1)`,
            },
        ],
    ],
    'An edit belongs to whoever touched it last': [
        [
            'after someone changes it',
            SAW,
            [
                ['ann', 'fm: |0|', '1'],
                ['ben', 'fm: |1|', '25'],
            ],
            { ann: SAW, ben: "x: $saw('c', { shape: 1, fm: 25 })" },
        ],
        [
            'after someone moves it, with what is changed in it',
            SAW,
            [
                ['ben', 'shape: |1|', '3'],
                ['ann', '|shape: 3, |', ''],
                ['ann', 'fm: 0||', ', shape: 3'],
            ],
            {
                ann: "x: $saw('c', { fm: 0, shape: 3 })",
                ben: SAW,
                holds: { 'track:x::saw.shape': 'ann' },
            },
        ],
        [
            'after someone moves the method it is in',
            "x: $saw('c').lpf(800).amp(2)",
            [
                ['ben', '|800|', '400'],
                ['ann', '|.lpf(400)|', ''],
                ['ann', '.amp(2)||', '.lpf(400)'],
            ],
            {
                ann: "x: $saw('c').amp(2).lpf(400)",
                ben: "x: $saw('c').lpf(800).amp(2)",
            },
        ],
        [
            'after someone moves the track it is in',
            `${TWO}\n`,
            [
                ['ben', 'fm: |0|', '1'],
                ['ann', "|x: $saw('c', { shape: 1, fm: 1 })\n|", ''],
                ['ann', '$noise()\n||', "x: $saw('c', { shape: 1, fm: 1 })\n"],
            ],
            {
                ann: "y: $noise()\nx: $saw('c', { shape: 1, fm: 1 })\n",
                ben: `${TWO}\n`,
            },
        ],
        [
            'after someone renames a name in it',
            "const root = 'c'\nx: $saw(root)",
            [
                ['ben', '$saw(root)||', '\ny: $sine(root)'],
                ['ann', 'const |root|', 'base'],
                ['ann', '$saw(|root|)', 'base'],
                ['ann', '$sine(|root|)', 'base'],
            ],
            {
                ann: "const base = 'c'\nx: $saw(base)\ny: $sine(base)",
                ben: "const root = 'c'\nx: $saw(root)",
                holds: {
                    'const:base': 'ann',
                    'const:root::delete': 'ann',
                    'track:x::saw.freq': 'ann',
                    'track:y': 'ann',
                },
            },
        ],
        [
            'until it is put back to what is playing',
            SAW,
            [
                ['ann', 'fm: |0|', '1'],
                ['ben', 'fm: |1|', '0'],
            ],
            { ann: SAW, ben: SAW, holds: {} },
        ],
        [
            'until it plays',
            SAW,
            [
                ['ann', 'fm: |0|', '1'],
                ['ann', 'plays'],
            ],
            {
                ann: "x: $saw('c', { shape: 1, fm: 1 })",
                ben: "x: $saw('c', { shape: 1, fm: 1 })",
                holds: {},
            },
        ],
    ],
    "If your edits need someone else's": [
        [
            'you are asked for theirs',
            "x: $saw('c')",
            [
                ['ben', '||x:', "const root = 'd'\n"],
                ['ann', "$saw(|'c'|)", 'root'],
            ],
            {
                ann: null,
                annNeeds: ['ben'],
                ben: "const root = 'd'\nx: $saw('c')",
            },
        ],
        [
            'you are asked for their track',
            "x: $saw('c')",
            [
                ['ben', '||x:', "low: $sine('d')\n"],
                ['ann', "$saw('c')||", '.add(low)'],
            ],
            {
                ann: null,
                annNeeds: ['ben'],
                ben: "low: $sine('d')\nx: $saw('c')",
            },
        ],
    ],
    'In code that is playing, each option, value and list entry is its own piece.':
        [
            [
                'as options that a module had none of before are',
                "x: $saw('c')",
                [
                    ['ann', "'c'||", ', { fm: 1 }'],
                    ['ben', 'fm: 1||', ', sync: 2'],
                ],
                {
                    ann: "x: $saw('c', { fm: 1 })",
                    ben: "x: $saw('c', { sync: 2 })",
                },
            ],
            [
                'as values are',
                SAW,
                [
                    ['ann', 'shape: |1|', '3'],
                    ['ben', 'fm: |0|', '4'],
                ],
                {
                    ann: "x: $saw('c', { shape: 3, fm: 0 })",
                    ben: "x: $saw('c', { shape: 1, fm: 4 })",
                },
            ],
            [
                'as list entries are',
                "x: $mix([$saw('c')])",
                [
                    ['ann', "$saw('c')||", ', $noise()'],
                    ['ben', '$noise()||', ", $sine('e')"],
                ],
                {
                    ann: "x: $mix([$saw('c'), $noise()])",
                    ben: "x: $mix([$saw('c'), $sine('e')])",
                },
            ],
        ],
    'Moving a control or formatting never changes whose code it is.': [
        [
            'as a slider in a new track does not',
            TWO,
            [
                ['ann', '$noise()||', "\nz: $slider('a', 1, 0, 5)"],
                ['ben', "'a', |1|", '2', 'control'],
            ],
            {
                ann: `${TWO}\nz: $slider('a', 2, 0, 5)`,
                ben: TWO,
                holds: { 'track:z': 'ann' },
            },
        ],
        [
            'as formatting a new track does not',
            TWO,
            [
                ['ann', '$noise()||', "\nz: $saw('e',{fm:1})"],
                ['ben', "'e',|{fm:1}|", ' { fm: 1 }', 'format'],
            ],
            {
                ann: `${TWO}\nz: $saw('e', { fm: 1 })`,
                ben: TWO,
                holds: { 'track:z': 'ann' },
            },
        ],
    ],
    'Redo makes your edit again': [
        [
            'and takes what it changes',
            "x: $saw('c')",
            [
                ['ben', "'c'||", ', { fm: 1 }'],
                ['ann', 'fm: |1|', '5'],
                ANN_UNDOES,
                ANN_REDOES,
            ],
            { ann: "x: $saw('c', { fm: 5 })", ben: "x: $saw('c')" },
        ],
    ],
    'Undo gives back what you took.': [
        [
            'to whoever had it',
            TWO,
            [NEW, ['ben', "$sine('|e|'", 'g'], BEN_UNDOES],
            { ann: WITH_NEW, ben: TWO, holds: { 'track:z': 'ann' } },
        ],
        [
            'unless someone else has changed it since',
            TWO,
            [
                NEW,
                ['ben', "$sine('|e|'", 'g'],
                ['host', "$sine('g')||", '.amp(1)'],
                BEN_UNDOES,
            ],
            {
                ann: TWO,
                ben: TWO,
                holds: { 'track:z': 'host' },
                text: `${TWO}\nz: $sine('e').amp(1)`,
            },
        ],
    ],
    'Undo takes back only what you did.': [
        [
            'and leaves options among them, with their braces',
            "x: $saw('c')",
            [
                ['ann', "'c'||", ', { fm: 1, pw: 2 }'],
                ['ben', 'fm: 1||', ', sync: 2'],
                ANN_UNDOES,
            ],
            {
                ann: "x: $saw('c')",
                ben: "x: $saw('c', { sync: 2 })",
                text: "x: $saw('c', { sync: 2 })",
            },
        ],
    ],
    'What someone else deleted stays deleted.': [
        [
            'and undo goes on to the edit before it',
            TWO,
            [
                ['ann', '$noise(||)', "'pink'"],
                ['ann', 'fm: 0||', ', pw: 2'],
                ['ben', '|, pw: 2|', ''],
                ANN_UNDOES,
            ],
            { ann: TWO, ben: TWO, holds: {}, text: TWO },
        ],
        [
            'and redo brings that one back',
            TWO,
            [
                ['ann', '$noise(||)', "'pink'"],
                ['ann', 'fm: 0||', ', pw: 2'],
                ['ben', '|, pw: 2|', ''],
                ANN_UNDOES,
                ANN_REDOES,
            ],
            { ann: `${SAW}\ny: $noise('pink')`, ben: TWO },
        ],
        [
            'and a deleted track does too',
            TWO,
            [
                ['ann', 'fm: |0|', '1'],
                NEW,
                ['ben', "|\nz: $sine('e')|", ''],
                ANN_UNDOES,
            ],
            { ann: TWO, ben: TWO, holds: {}, text: TWO },
        ],
        [
            'and stays theirs to play where that was playing',
            SAW,
            [
                ['ann', 'shape: |1|', '3'],
                ['ben', '|shape: 3, |', ''],
                ANN_UNDOES,
            ],
            { ann: SAW, ben: "x: $saw('c', { fm: 0 })" },
        ],
    ],
    'When someone leaves': [
        [
            'nobody else’s update plays their edits',
            SAW,
            [
                ['ben', 'fm: |0|', '1'],
                ['ben', 'leaves'],
                ['ann', 'shape: |1|', '3'],
            ],
            {
                ann: "x: $saw('c', { shape: 3, fm: 0 })",
                ben: "x: $saw('c', { shape: 1, fm: 1 })",
                text: "x: $saw('c', { shape: 3, fm: 1 })",
            },
        ],
        [
            'they get them back when they rejoin',
            SAW,
            [
                ['ben', 'fm: |0|', '1'],
                ['ben', 'leaves'],
                ['ben', 'rejoins'],
                ['ben', 'fm: 1||', ', pw: 2'],
            ],
            { ann: SAW, ben: "x: $saw('c', { shape: 1, fm: 1, pw: 2 })" },
        ],
        [
            'they do not get one that someone else has changed since',
            SAW,
            [
                ['ben', 'fm: |0|', '1'],
                ['ben', 'leaves'],
                ['ann', 'fm: |1|', '5'],
                ['ben', 'rejoins'],
            ],
            { ann: "x: $saw('c', { shape: 1, fm: 5 })", ben: SAW },
        ],
    ],
    'Whoever deleted your code can bring it back.': [
        [
            'also after you undo',
            SAW,
            [
                ['ann', 'fm: 0||', ', pw: 2'],
                ['ben', '|, pw: 2|', ''],
                ANN_UNDOES,
                BEN_UNDOES,
            ],
            { ann: "x: $saw('c', { shape: 1, fm: 0, pw: 2 })", ben: SAW },
        ],
        [
            'as a track',
            TWO,
            [NEW, ['ben', "|\nz: $sine('e')|", ''], BEN_UNDOES],
            { ann: WITH_NEW, ben: TWO, holds: { 'track:z': 'ann' } },
        ],
    ],
    'Your update plays your edits.': [
        [
            'and leaves the others’ as they are',
            TWO,
            [
                ['ann', 'fm: |0|', '1'],
                ['ben', '$noise(||)', "'pink'"],
            ],
            {
                ann: "x: $saw('c', { shape: 1, fm: 1 })\ny: $noise()",
                ben: `${SAW}\ny: $noise('pink')`,
            },
        ],
        [
            'and is stopped by unfinished code of yours, not of theirs',
            TWO,
            [
                ['ann', 'fm: |0|', '1'],
                ['ben', '$noise(||)', "'pink"],
            ],
            {
                ann: "x: $saw('c', { shape: 1, fm: 1 })\ny: $noise()",
                ben: null,
            },
        ],
    ],
};

describe('the guide', () => {
    it('has each rule, and no others', () => {
        const file = '../../../renderer/docs/guide/sessions.mdx';
        const guide = readFileSync(
            path.join(import.meta.dirname, file),
            'utf8',
        );
        const sections = guide
            .split(/^## /m)
            .filter((each) => /^(?:Undoing together|Whose edit)/.test(each));
        expect(sections).toHaveLength(2);
        const rules = [...sections.join('').matchAll(/^- \*\*([^*]+)\*\*/gm)];
        const names = rules.map(([, name]) => name.replaceAll(/\s+/g, ' '));
        expect(names.toSorted()).toEqual(Object.keys(RULES).toSorted());
    });
});

describe.each(Object.entries(RULES))('%s', (_, cases) => {
    endEach();
    check('it', cases);
});
