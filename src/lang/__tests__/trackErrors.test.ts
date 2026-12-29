import { describe, expect, test } from 'vitest';
import { DIAGNOSTIC_CODES } from '@shoreline/lang';
import { errorsIn } from './errorsIn';

/** The error for a track whose name the patch declares elsewhere. */
const clashOf = (name: string) => [
    name,
    DIAGNOSTIC_CODES.TRACK_LABEL,
    `\`${name}\`: ${name} is already declared, and a track label declares its name too`,
];

describe('a track label', () => {
    test.each<[string, [string, string][]]>([
        [
            'const f = () => { inner: $saw(1) }',
            [
                [
                    'inner',
                    '`inner`: labels declare tracks, so they only go at the top level of a patch',
                ],
            ],
        ],
        [
            'kick: const x = 1',
            [
                [
                    'kick',
                    '`kick`: a track label goes before a signal, a picture or a $bus',
                ],
            ],
        ],
        ['kick: 1, 2', [['kick', '`kick`: a track takes one expression']]],
        [
            'kick$63: $saw(1)',
            [
                [
                    'kick$63',
                    "`kick$63`: a stereo track's channel must be 0-62, got 63",
                ],
            ],
        ],
        [
            'a\\u0062: $sine(220)',
            [['a\\u0062', '`ab`: invalid track statement']],
        ],
        [
            'kick: $saw(1)\n_kick: $sine(2)',
            [['_kick', '`_kick`: there is already a track named kick']],
        ],
        [
            'bass$missing: $saw(1)',
            [['missing', '`bass$missing`: there is no track named missing']],
        ],
        [
            'a$b: $group()\nb$a: $group()',
            [
                ['b', '`a$b`: a plays back into a (group cycle)'],
                ['a', '`b$a`: b plays back into b (group cycle)'],
            ],
        ],
        ['a$a: $group()', [['a', '`a$a`: a plays back into a (group cycle)']]],
        [
            'x$a: $saw(1)\na$b: $group()\nb$a: $group()',
            [
                ['a', '`x$a`: x plays back into a (group cycle)'],
                ['b', '`a$b`: a plays back into a (group cycle)'],
                ['a', '`b$a`: b plays back into b (group cycle)'],
            ],
        ],
    ])('%s', (source, expected) => {
        expect(errorsIn(source)).toEqual(
            expected.map(([text, message]) => [
                text,
                DIAGNOSTIC_CODES.TRACK_LABEL,
                message,
            ]),
        );
    });
});

describe("a picture's label", () => {
    const noMono = (label: string, stereo: string) =>
        `\`${label}\`: a picture has no mono. Write \`${stereo}\`.`;
    const noNumber = (label: string, number: number) =>
        `\`${label}\`: a picture's number must be 0-15, got ${number}`;
    const inSounds = (label: string, group: string) =>
        `\`${label}\`: ${group} is a group of sounds, from $group(). Only a sound can play into it: a picture plays into a $v.group()`;
    const noGroup = (label: string, name: string) =>
        `\`${label}\`: ${name} is not a group. A group of pictures is a track whose value is $v.group()`;
    const inPictures = (label: string, group: string) =>
        `\`${label}\`: ${group} is a group of pictures, from $v.group(). Only a picture can play into it: a sound plays into a $group()`;
    const cycle = (label: string, name: string, into: string) =>
        `\`${label}\`: ${name} plays back into ${into} (group cycle)`;

    test.each(['pic', '_pic', 'S_pic', 'S__pic', 'pic$0', 'pic$1', '_pic$15'])(
        'can be %s',
        (label) => {
            expect(errorsIn(`${label}: $v.osc(10)`)).toEqual([]);
        },
    );

    test.each<[string, [string, string][]]>([
        ['pic$16: $v.osc(10)', [['16', noNumber('pic$16', 16)]]],
        ['pic$16m: $v.osc(10)', [['16m', noNumber('pic$16m', 16)]]],
        ['_pic$63: $v.osc(10)', [['_pic$63', noNumber('_pic$63', 63)]]],
        ['pic$0m: $v.osc(10)', [['0m', noMono('pic$0m', 'pic$0')]]],
        ['S_pic$3m: $v.osc(10)', [['3m', noMono('S_pic$3m', 'S_pic$3')]]],
        [
            'pic$drums: $v.osc(10)\ndrums: $group()',
            [['drums', inSounds('pic$drums', 'drums')]],
        ],
        [
            '_pic$none: $v.osc(10)',
            [['none', '`_pic$none`: there is no track named none']],
        ],
        [
            'pic$bass: $v.osc(10)\nbass: $saw(1)',
            [['bass', noGroup('pic$bass', 'bass')]],
        ],
        [
            'pic$verb: $v.osc(10)\nverb: $bus()',
            [['verb', noGroup('pic$verb', 'verb')]],
        ],
        ['pic$pic: $v.osc(10)', [['pic', noGroup('pic$pic', 'pic')]]],
        [
            'pic: $v.osc(10)\nverb$pic: $bus()',
            [['pic', '`verb$pic`: pic is a picture, not a group']],
        ],
        [
            'kick$shapes: $saw(1)\nshapes: $v.group()',
            [['shapes', inPictures('kick$shapes', 'shapes')]],
        ],
        ...['clip.audio', 'clip._playhead', '$v.osc(1).toCV()'].map(
            (sound): [string, [string, string][]] => [
                `const clip = $v.video('/a.mp4')\nkick$shapes: ${sound}\nshapes: $v.group()`,
                [['shapes', inPictures('kick$shapes', 'shapes')]],
            ],
        ),
        [
            'drums$shapes: $group()\nshapes: $v.group()',
            [['shapes', inPictures('drums$shapes', 'shapes')]],
        ],
        [
            'shapes$drums: $v.group()\ndrums: $group()',
            [['drums', inSounds('shapes$drums', 'drums')]],
        ],
        ['a$a: $v.group()', [['a', cycle('a$a', 'a', 'a')]]],
        [
            'pic$a: $v.osc(10)\na$b: $v.group()\nb$a: $v.group()',
            [
                ['a', cycle('pic$a', 'pic', 'a')],
                ['b', cycle('a$b', 'a', 'a')],
                ['a', cycle('b$a', 'b', 'b')],
            ],
        ],
        [
            'pic: $v.osc(10)\nkick$pic: $saw(1)',
            [['pic', '`kick$pic`: pic is a picture, not a group']],
        ],
        [
            'pic$kick: $v.osc(10)\nkick$pic: $saw(1)',
            [
                ['kick', noGroup('pic$kick', 'kick')],
                ['pic', '`kick$pic`: pic is a picture, not a group'],
            ],
        ],
        [
            'pic$drums: $v.osc(10)\ndrums$pic: $group()\nkick$drums: $saw(1)',
            [
                ['drums', inSounds('pic$drums', 'drums')],
                ['pic', '`drums$pic`: pic is a picture, not a group'],
                ['drums', cycle('kick$drums', 'kick', 'drums')],
            ],
        ],
    ])('has one error for each wrong end: %s', (source, expected) => {
        expect(errorsIn(source)).toEqual(
            expected.map(([text, message]) => [
                text,
                DIAGNOSTIC_CODES.TRACK_LABEL,
                message,
            ]),
        );
    });
});

describe('a track and a := name', () => {
    test.each([
        'bass: $saw(bass := 2)',
        'const x = $sine(kick := 2)\nkick: $saw(1)',
        'const f = () => $sine(kick := 2)\nkick: $saw(1)',
        'if (x) $sine(kick := 2)\nkick: $saw(1)',
        '$sine(kick := 2)\nkick: $saw(1)',
        'const _ = x ? (kick := 2) : 0\nkick: $saw(1)',
    ])(
        'can share a name because `:=` stays expression-scoped: %s',
        (source) => {
            expect(errorsIn(source)).toEqual([]);
        },
    );
});

describe('a track and another declaration', () => {
    test.each([
        ['const kick = 1', true],
        ['{ const kick = 1 }', false],
        ['const f = (kick: number) => { var kick = 1 }', false],
        ['const _ = () => { namespace N { var kick = 1 } }', false],
        ['const _ = () => { class A { static { var kick = 1 } } }', false],
        ['type kick = number', false],
        ['interface kick {}', false],
    ])('%s takes the name of a track: %s', (declaration, taken) => {
        for (const source of [
            `${declaration}\nkick: $saw(1)`,
            `kick: $saw(1)\n${declaration}`,
        ]) {
            expect(errorsIn(source), source).toEqual(
                taken ? [clashOf('kick')] : [],
            );
        }
    });
});

describe('.track(…)', () => {
    const misplaced = [
        'track',
        DIAGNOSTIC_CODES.TRACK_CALL,
        "`.track(…)` sets how a track mixes, so it goes only on a track's whole value, as in `lead: $saw('c3').track({ gain: 2 })`.",
    ];

    test.each([
        "lead: $saw('c3').track({ gain: 2 })",
        "lead: $saw('c3').track().scope().scope({ msPerFrame: 50 })",
        "lead: ($saw('c3').track() as Track<Collection>)",
        "lead: $saw('c3')?.track()",
        'const mk = () => $bus((mix) => mix.plate())\nverb: mk().track({ gain: 2 })',
    ])('goes on a track’s whole value: %j', (source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test.each([
        "$saw('c3').track()",
        "lead: $saw('c3').track().lpf(1)",
        "lead: $saw('c3').track({ gain: 2 }).track()",
        "lead: true ? $saw('c3').track() : $saw('c4')",
        "const t = $saw('c3').track()\nlead: t",
        'const mk = () => $bus((mix) => mix.plate()).track({})\nverb: mk()',
        "lead: $saw('c3').pipe((s) => s.track())",
    ])('is an error anywhere else: %j', (source) => {
        expect(errorsIn(source)).toEqual([misplaced]);
    });
});
