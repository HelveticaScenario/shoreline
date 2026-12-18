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
            [['kick', '`kick`: a track label goes before a signal or a $bus']],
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

describe('a track and a := name', () => {
    test.each([
        'bass: $saw(bass := 2)',
        'const x = $sine(kick := 2)\nkick: $saw(1)',
        'const f = () => $sine(kick := 2)\nkick: $saw(1)',
        'const _ = { if (x) $sine(kick := 2) }\nkick: $saw(1)',
        'const _ = { $sine(kick := 2) }\nkick: $saw(1)',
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
        ['const _ = { const kick = 1 }', false],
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
        "const _ = { $saw('c3').track() }",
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
