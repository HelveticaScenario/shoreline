/**
 * What someone moved or renamed is followed from edit to edit, so it is that
 * whatever becomes of it, and code that only looks like it is not.
 */

import { describe, expect, it } from 'vitest';
import {
    ANN,
    BOB,
    CY,
    make,
    moveSession,
    PATH,
    type Step,
} from './moveSession';

const TRACKS = [
    "a: $saw('c2')",
    "b: $sine('e4')",
    "c: $pulse('g3')",
    'd: $noise()',
] as const;
const [A, B, C, D] = TRACKS;

/** The performers whose edits an update asks for, and what plays with those. */
type Update = readonly [asked: readonly string[], source: string];

type Case = readonly [
    what: string,
    playing: string,
    steps: readonly Step[],
    updates: Readonly<Record<string, Update>>,
];

const linesOf = (...lines: readonly string[]) =>
    lines.map((line) => `${line}\n`).join('');

/** Deletes some code and types other code there, key by key. */
function typedOver(
    who: string,
    [before, after]: readonly [string, string],
    was: string,
    is: string,
): Step[] {
    const texts = [
        ...Array.from(was, (_, i) => was.slice(0, was.length - i)),
        ...Array.from({ length: is.length + 1 }, (_, i) => is.slice(0, i)),
    ];
    return texts
        .slice(1)
        .map((text, i) => [
            who,
            `${before}${texts[i]}${after}`,
            `${before}${text}${after}`,
        ]);
}

const checkUpdates = (cases: readonly Case[]) =>
    it.each(cases)('%s', async (_, playing, steps, updates) => {
        for (const [who, [asked, source]] of Object.entries(updates)) {
            const made = await moveSession(playing);
            make(made, steps);
            const update = await made.agree(who);
            expect(
                [...new Set(update.edits.map(({ peerId }) => peerId))],
                who,
            ).toEqual(asked);
            expect(update.source, who).toBe(source);
        }
    });

describe('what someone else changes of it plays in one place', () => {
    checkUpdates([
        [
            'the notes of a renamed track',
            linesOf("bass: $saw($cycle('c2 e2 g2'))", D),
            [
                [ANN, 'bass', 'low'],
                [BOB, 'c2 e2 g2', 'f2 a2 c3'],
            ],
            {
                [ANN]: [[BOB], linesOf("low: $saw($cycle('f2 a2 c3'))", D)],
                [BOB]: [[ANN], linesOf("low: $saw($cycle('f2 a2 c3'))", D)],
            },
        ],
        [
            'a method added to a renamed track, which another then moves past',
            linesOf(...TRACKS),
            [
                [ANN, 'b:', 'lead:'],
                [BOB, "$sine('e4')", "$sine('e4').amp(3)"],
                [BOB, 1, A],
            ],
            {
                [ANN]: [[BOB], linesOf("lead: $sine('e4').amp(3)", A, C, D)],
                [BOB]: [[ANN], linesOf("lead: $sine('e4').amp(3)", A, C, D)],
            },
        ],
        [
            'the value of a renamed constant',
            linesOf('const cut = 800', `${A}.lpf(cut)`),
            [
                [ANN, 'const cut', 'const cutoff'],
                [ANN, '(cut)', '(cutoff)'],
                [BOB, '800', '900'],
            ],
            {
                [ANN]: [
                    [BOB],
                    linesOf('const cutoff = 900', `${A}.lpf(cutoff)`),
                ],
                [BOB]: [
                    [ANN],
                    linesOf('const cutoff = 900', `${A}.lpf(cutoff)`),
                ],
            },
        ],
        [
            'a moved list entry, though whoever moved it adds one with the same module',
            linesOf("a: $mix([$saw('c2'), $sine('e4'), $noise()])", B),
            [
                [ANN, "$saw('c2'), ", ''],
                [ANN, '$noise()', "$noise(), $saw('c2')"],
                [BOB, 'c2', 'd2'],
                [ANN, "$sine('e4')", "$sine('e4'), $saw('g2')"],
            ],
            {
                [ANN]: [
                    [BOB],
                    linesOf(
                        "a: $mix([$sine('e4'), $saw('g2'), $noise(), $saw('d2')])",
                        B,
                    ),
                ],
                [BOB]: [
                    [ANN],
                    linesOf("a: $mix([$sine('e4'), $noise(), $saw('d2')])", B),
                ],
            },
        ],
        [
            'a moved track that they rename, with one like it added where it was',
            linesOf(A, B, D),
            [
                [ANN, `${B}\n`, ''],
                [ANN, D, `${D}\n${B}`],
                [BOB, 'b:', 'lead:'],
                [ANN, D, `c: $sine('b2')\n${D}`],
            ],
            {
                [ANN]: [
                    [BOB],
                    linesOf(A, "c: $sine('b2')", D, "lead: $sine('e4')"),
                ],
                [BOB]: [[ANN], linesOf(A, D, "lead: $sine('e4')")],
            },
        ],
        [
            // As the text says it, `aw('c2'), $s` goes and `), $saw('c2'` comes.
            'a list entry whose move is told as less than all of it',
            linesOf("a: $mix([$saw('c2'), $sine('e4'), $noise()])", B),
            [
                [ANN, "$saw('c2'), $sine", '$sine'],
                [ANN, '$noise()', "$noise(), $saw('c2')"],
                [ANN, "$sine('e4')", "$sine('e4'), $saw('g2')"],
                [BOB, 'c2', 'd2'],
            ],
            {
                [ANN]: [
                    [BOB],
                    linesOf(
                        "a: $mix([$sine('e4'), $saw('g2'), $noise(), $saw('d2')])",
                        B,
                    ),
                ],
                [BOB]: [
                    [ANN],
                    linesOf("a: $mix([$sine('e4'), $noise(), $saw('d2')])", B),
                ],
            },
        ],
    ]);
});

describe('asks nobody where nothing moved', () => {
    checkUpdates([
        [
            'as numbers step up to the ones beside them',
            linesOf('a: $arp([0, 3, 7, 10])'),
            [
                [ANN, '[0, 3', '[3, 3'],
                [ANN, '3, 3, 7', '3, 5, 7'],
                [BOB, '3, 5, 7', '3, 6, 7'],
            ],
            {
                [ANN]: [[], linesOf('a: $arp([3, 3, 7, 10])')],
                [BOB]: [[], linesOf('a: $arp([0, 6, 7, 10])')],
            },
        ],
        [
            'as a length becomes that of the next part',
            linesOf("a: $arrange([4, $saw('c2')], [8, $sine('e4')])"),
            [
                [ANN, '[4,', '[8,'],
                [ANN, "[8, $sine('e4')", "[16, $sine('e4')"],
                [BOB, "[8, $saw('c2')", "[6, $saw('c2')"],
            ],
            {
                [ANN]: [
                    [],
                    linesOf("a: $arrange([4, $saw('c2')], [16, $sine('e4')])"),
                ],
                [BOB]: [
                    [],
                    linesOf("a: $arrange([6, $saw('c2')], [8, $sine('e4')])"),
                ],
            },
        ],
        [
            'as a method goes from one call and comes to another with a new value',
            linesOf("a: $mix([$saw('c2').lpf(800), $saw('e2')])"),
            [
                [ANN, '.lpf(800)', ''],
                [ANN, "$saw('e2')", "$saw('e2').lpf(400)"],
                [BOB, '400', '500'],
            ],
            {
                [ANN]: [[], linesOf("a: $mix([$saw('c2'), $saw('e2')])")],
                [BOB]: [
                    [],
                    linesOf(
                        "a: $mix([$saw('c2').lpf(800), $saw('e2').lpf(500)])",
                    ),
                ],
            },
        ],
        [
            'as numbers are typed that start with one that someone deleted',
            linesOf('a: $arp([1, 2, 3])'),
            [
                [ANN, '1, ', ''],
                ...typedOver(CY, ['[', '2'], '', '11, '),
                [BOB, '11', '1'],
                [BOB, '[1,', '[12,'],
            ],
            {
                [ANN]: [[], linesOf('a: $arp([2, 3])')],
                [BOB]: [[], linesOf('a: $arp([1, 12, 2, 3])')],
                [CY]: [[], linesOf('a: $arp([1, 2, 3])')],
            },
        ],
        [
            'as another option is typed that starts like the one deleted there',
            linesOf("a: $saw('c2', { gate: 1, fm: 2, pw: 3 })"),
            [
                ...typedOver(ANN, ['gate: 1, ', ', pw'], 'fm: 2', 'fmMode: 4'),
                [BOB, 'fmMode: 4', 'fmMode: 5'],
            ],
            {
                [ANN]: [[], linesOf("a: $saw('c2', { gate: 1, pw: 3 })")],
                [BOB]: [
                    [],
                    linesOf(
                        "a: $saw('c2', { gate: 1, fmMode: 5, fm: 2, pw: 3 })",
                    ),
                ],
            },
        ],
    ]);
});

describe('someone else who deletes it', () => {
    const BLANKS = `${TRACKS.join('\n\n')}\n`;
    const LIST = [
        'a: $mix([',
        "    $saw('c2'),",
        "    $sine('e4'),",
        '    $noise(),',
        '])',
    ];

    checkUpdates([
        [
            'and all that it went past has none of it play',
            linesOf(...TRACKS),
            [
                [BOB, -1, B],
                [CY, linesOf(B, A), ''],
            ],
            {
                [BOB]: [[], linesOf(...TRACKS)],
                [CY]: [[], linesOf(C, D)],
            },
        ],
        [
            'and some of what it went past asks for what takes it away',
            linesOf(...TRACKS),
            [
                [BOB, -1, C],
                [BOB, -1, C],
                [CY, linesOf(C, A), ''],
            ],
            { [CY]: [[BOB], linesOf(B, D)] },
        ],
        [
            'and every track has nothing play',
            linesOf(...TRACKS),
            [
                [BOB, 1, A],
                [CY, linesOf(B, A, C, D), ''],
            ],
            { [BOB]: [[], linesOf(...TRACKS)], [CY]: [[], ''] },
        ],
        [
            'once it was changed too has it gone',
            linesOf(...TRACKS),
            [
                [BOB, 1, A],
                [BOB, 1, A],
                [BOB, 'c2', 'd2'],
                [CY, linesOf("a: $saw('d2')"), ''],
            ],
            {
                [BOB]: [[], linesOf(B, C, A, D)],
                [CY]: [[], linesOf(B, C, D)],
            },
        ],
        [
            'where a blank line follows it has it gone',
            BLANKS,
            [
                [BOB, `${A}\n\n`, ''],
                [BOB, C, `${A}\n\n${C}`],
                [CY, `${A}\n\n`, ''],
            ],
            {
                [BOB]: [[], `${[B, A, C, D].join('\n\n')}\n`],
                [CY]: [[], `${[B, C, D].join('\n\n')}\n`],
            },
        ],
        [
            'from a list, where it was changed too, has it gone',
            linesOf(...LIST),
            [
                [BOB, 1, LIST[1]],
                [BOB, 'c2', 'd2'],
                [CY, "    $saw('d2'),\n", ''],
            ],
            {
                [BOB]: [
                    [],
                    linesOf(LIST[0], LIST[2], LIST[1], LIST[3], LIST[4]),
                ],
                [CY]: [[], linesOf(LIST[0], LIST[2], LIST[3], LIST[4])],
            },
        ],
    ]);

    it.each([
        ['alone', linesOf(A)],
        ['with some of what it went past', linesOf(C, A)],
        ['with every other track', linesOf(B, C, A, D)],
    ])('%s gives it back as they undo that', async (_, code) => {
        const playing = linesOf(...TRACKS);
        const made = await moveSession(playing);
        make(made, [
            [BOB, 1, A],
            [BOB, 1, A],
        ]);
        const text = made.text();
        const at = text.indexOf(code);
        made.change(code, '', CY);
        made.edit(CY, PATH, (doc) => doc.insert(at, code), 'undo');
        expect(made.text()).toBe(text);
        expect(await made.agree(CY)).toEqual({ edits: [], source: playing });
        expect(await made.agree(BOB)).toEqual({ edits: [], source: text });
    });
});
