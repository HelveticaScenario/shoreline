/**
 * What someone moved or renamed is deleted in one place and new in another. An
 * update has both or neither, whoever has taken one of them since.
 */

import { describe, expect, it } from 'vitest';
import { ANN, BOB, CY, make, moveSession, type Step } from './moveSession';

const [A, B, C, D] = [
    "a: $saw('c2')",
    "b: $sine('e4')",
    "c: $pulse('g3')",
    'd: $noise()',
];
const TRACKS = `${A}\n${B}\n${D}\n`;
const LONG = `${A}\n    .lpf(800, 1)\n    .amp(3)`;
const TEMPO = '$setTempo(120)';

describe('what someone moved or renamed and someone else edits', () => {
    it.each<
        [
            what: string,
            playing: readonly string[],
            steps: readonly Step[],
            text: readonly string[],
        ]
    >([
        [
            'a track that was renamed and changed',
            [A, 'kick: $noise().amp(3)', C],
            [
                [BOB, 'kick:', 'snare:'],
                [BOB, 'amp(3)', 'amp(4)'],
                [CY, '$noise()', '$noise(0.5)'],
            ],
            [A, 'snare: $noise(0.5).amp(4)', C],
        ],
        [
            'a renamed track, commented out',
            [A, B, D],
            [
                [BOB, 'b:', 'kick:'],
                [CY, 'kick:', '// kick:'],
            ],
            [A, "// kick: $sine('e4')", D],
        ],
        [
            'a setting',
            [B, TEMPO, D],
            [
                [BOB, `${TEMPO}\n`, ''],
                [BOB, 'b:', `${TEMPO}\nb:`],
                [CY, '120', '130'],
            ],
            ['$setTempo(130)', B, D],
        ],
        [
            'a track moved back to where the one above has gone',
            [LONG, B, `${C}\n    .amp(2)`, D],
            [
                [CY, -1, `${C}\n    .amp(2)`],
                [BOB, -1, B],
                [BOB, -1, B],
                [CY, 1, LONG],
            ],
            [B, LONG, `${C}\n    .amp(2)`, D],
        ],
    ])('plays in one place: %s', async (_, playing, steps, text) => {
        for (const who of [BOB, CY]) {
            const made = await moveSession(`${playing.join('\n')}\n`);
            make(made, steps);
            const { edits, source } = await made.agree(who);
            expect(new Set(edits.map(({ peerId }) => peerId))).toEqual(
                new Set([who === BOB ? CY : BOB]),
            );
            expect(source).toBe(`${text.join('\n')}\n`);
        }
    });

    it.each<
        [
            what: string,
            playing: string,
            steps: readonly Step[],
            moved: string,
            left: string,
        ]
    >([
        [
            'a method',
            `${A}\n    .lpf(3)\n    .amp(4)\n    .hpf(5)\n${B}\n`,
            [
                [ANN, 'amp(4)', 'amp(7)'],
                [BOB, 1, '    .lpf(3)'],
                [CY, 'lpf(3)', 'lpf(9)'],
            ],
            '    .amp(4)\n    .lpf(9)\n',
            '.lpf(3)',
        ],
        [
            'a list entry',
            "a: $mix([\n    $saw('c2'),\n    $sine('e4'),\n    $noise(),\n])\n",
            [
                [ANN, 'e4', 'g4'],
                [BOB, 1, "    $saw('c2'),"],
                [CY, 'c2', 'd2'],
            ],
            "[\n    $sine('e4'),\n    $saw('d2'),",
            "$saw('c2')",
        ],
        [
            'a method moved past another that someone else commented out',
            `${A}\n    .lpf(3)\n    .amp(4)\n    .hpf(5)\n${B}\n`,
            [
                [BOB, '.hpf(5)', '.pan(1)'],
                [CY, '.pan', '// .pan'],
                [BOB, 1, '    .amp(4)'],
            ],
            '    .lpf(3)\n    // .pan(1)\n    .amp(4)\n',
            '.hpf(5)',
        ],
        [
            'a method moved past one that whoever edits it commented out',
            `${A}\n    .lpf(3)\n    .amp(4)\n    .hpf(5)\n${B}\n`,
            [
                [CY, '    .amp', '    // .amp'],
                [BOB, 1, '    .lpf(3)'],
                [CY, 'lpf(3)', 'lpf(9)'],
            ],
            '    // .amp(4)\n    .lpf(9)\n',
            '.lpf(3)',
        ],
        [
            'a moved method, changed in the comment that it was put in',
            `${A}\n    .lpf(3)\n    .amp(4)\n    .hpf(5)\n${B}\n`,
            [
                [BOB, 1, '    .lpf(3)'],
                [BOB, '    .lpf', '    // .lpf'],
                [CY, 'lpf(3)', 'lpf(9)'],
            ],
            '    .amp(4)\n    // .lpf(9)\n',
            '.lpf(3)',
        ],
        [
            'a moved method, commented out and in again',
            `${A}\n    .lpf(3)\n    .amp(4)\n    .hpf(5)\n${B}\n`,
            [
                [BOB, 1, '    .hpf(5)'],
                [BOB, -1, '    .hpf(5)'],
                [BOB, -1, '    .hpf(5)'],
                [BOB, '    .amp', '    // .amp'],
                [CY, '// .amp', '.amp'],
            ],
            '    .hpf(5)\n    .amp(4)\n',
            '//',
        ],
        [
            'a note that was moved in a list, with another deleted',
            'a: $arp([\n    1,\n    2,\n    3,\n    4,\n])\n',
            [
                [BOB, 1, '    1,'],
                [CY, '1,', '5,'],
                [BOB, '    4,\n', ''],
            ],
            '[\n    2,\n    5,\n    3,',
            ' 1,',
        ],
    ])('plays in one place: %s', async (_, playing, steps, moved, left) => {
        for (const who of [BOB, CY]) {
            const made = await moveSession(playing);
            make(made, steps);
            const { edits, source } = await made.agree(who);
            expect(edits).toEqual([
                { peerId: who === BOB ? CY : BOB, statement: 'a' },
            ]);
            expect(source).toContain(moved);
            expect(source).not.toContain(left);
        }
    });

    it.each<
        [
            what: string,
            playing: readonly string[],
            steps: readonly Step[],
            bobs: readonly string[],
            cys: readonly string[],
        ]
    >([
        [
            'a moved track that is deleted',
            [A, B, D],
            [
                [BOB, -1, B],
                [CY, `${B}\n`, ''],
            ],
            [B, A, D],
            [A, D],
        ],
        [
            'a renamed track that is deleted',
            [A, B, D],
            [
                [BOB, 'b:', 'kick:'],
                [CY, `${B.replace('b:', 'kick:')}\n`, ''],
            ],
            [A, B, D],
            [A, D],
        ],
        [
            'a deleted track that another was moved past',
            [A, B, D],
            [
                [BOB, -1, B],
                [CY, `${A}\n`, ''],
            ],
            [B, A, D],
            [B, D],
        ],
        [
            'a track that another was moved past, commented out',
            [A, B, D],
            [
                [BOB, 1, A],
                [CY, 'b:', '// b:'],
            ],
            [B, A, D],
            [A, `// ${B}`, D],
        ],
        [
            'a renamed track of several lines that another is moved past',
            [LONG, B, C],
            [
                [BOB, 'a:', 'kick:'],
                [CY, -1, B],
                [CY, -1, B],
                [CY, -1, B],
            ],
            [LONG.replace('a:', 'kick:'), B, C],
            [B, LONG, C],
        ],
        [
            'a changed track that another is moved past, renamed',
            [A, B, D],
            [
                [BOB, 'c2', 'd2'],
                [BOB, -1, B],
                [CY, 'a:', 'kick:'],
            ],
            [B, "a: $saw('d2')", D],
            ["kick: $saw('c2')", B, D],
        ],
        [
            'an entry that a changed one is moved past, by its new value',
            ['a: $mix([', "    $saw('c2'),", "    $sine('e4'),", '])'],
            [
                [BOB, 'c2', 'd2'],
                [BOB, -1, "    $sine('e4'),"],
                [CY, 'd2', 'g2'],
            ],
            ['a: $mix([', "    $sine('e4'),", "    $saw('c2'),", '])'],
            ['a: $mix([', "    $saw('g2'),", "    $sine('e4'),", '])'],
        ],
        [
            'a moved method that who comments it out takes whole',
            [A, '    .lpf(3)', '    .amp(4)', B],
            [
                [BOB, 1, '    .lpf(3)'],
                [CY, '    .lpf', '    // .lpf'],
            ],
            [A, '    .lpf(3)', '    .amp(4)', B],
            [A, '    .amp(4)', '    // .lpf(3)', B],
        ],
        [
            'a method beside one that was moved into a comment',
            [A, '    .lpf(3)', '    .amp(4)', '    .hpf(5)', B],
            [
                [BOB, 1, '    .lpf(3)'],
                [BOB, '    .lpf', '    // .lpf'],
                [CY, 'amp(4)', 'amp(7)'],
            ],
            [A, '    .amp(4)', '    // .lpf(3)', '    .hpf(5)', B],
            [A, '    .lpf(3)', '    .amp(7)', '    .hpf(5)', B],
        ],
    ])('asks nobody for %s', async (_, playing, steps, bobs, cys) => {
        const plays = { [BOB]: bobs, [CY]: cys };
        for (const who of [BOB, CY]) {
            const made = await moveSession(`${playing.join('\n')}\n`);
            make(made, steps);
            expect(await made.agree(who)).toEqual({
                edits: [],
                source: `${plays[who].join('\n')}\n`,
            });
        }
    });

    it('asks for the new name alone of a track that lost more', async () => {
        const made = await moveSession(`${A}.lpf(800, 1)\n${B}\n${C}\n`);
        make(made, [
            [BOB, 'a:', 'kick:'],
            [BOB, B, ''],
            [BOB, '.lpf(800, 1)', ''],
            [CY, 'kick:', 'bass:'],
        ]);
        expect(await made.agree(CY)).toEqual({
            edits: [{ peerId: BOB, statement: 'a' }],
            source: `${A.replace('a:', 'bass:')}\n${B}\n${C}\n`,
        });
    });

    it('asks nobody for an entry with the digits of a deleted one', async () => {
        const made = await moveSession(`a: $arp([1, 2, 3])\n${B}\n`);
        make(made, [
            [BOB, '2,', '2, 12,'],
            [CY, '12', '13'],
            [BOB, '1, ', ''],
        ]);
        expect(await made.run(CY)).toBe(`a: $arp([1, 2, 13, 3])\n${B}\n`);
        expect(await made.run(BOB)).toBe(`a: $arp([2, 13, 3])\n${B}\n`);
    });

    it('asks nobody for a value that someone writes in another call', async () => {
        const made = await moveSession(`${A}.lpf(1, 0.25).amp(3)\n${B}\n`);
        make(made, [
            [BOB, ', 0.25', ''],
            [BOB, 'amp(3)', 'amp(0.25)'],
            [CY, 'amp(0.25)', 'amp(0.5)'],
        ]);
        expect(await made.agree(CY)).toEqual({
            edits: [],
            source: `${A}.lpf(1, 0.25).amp(0.5)\n${B}\n`,
        });
    });

    it('asks nobody for a method that went to another track', async () => {
        const [from, to] = [`${A}.amp(3)`, `${B}.amp(3)`];
        const made = await moveSession(`${from}\n${B}\n`);
        make(made, [
            [BOB, from, A],
            [BOB, B, to],
            [CY, 'amp(3)', 'amp(4)'],
        ]);
        expect(await made.run(CY)).toBe(`${from}\n${B}.amp(4)\n`);
        expect(await made.run(BOB)).toBe(`${A}\n${B}.amp(4)\n`);
    });

    it('leaves a chain that a track is moved past in its order', async () => {
        const made = await moveSession(`${LONG}\n${B}\n${C}\n`);
        make(made, [
            [BOB, '\n    .amp(3)', ''],
            [CY, -1, B],
            [CY, -1, B],
        ]);
        expect(await made.run(CY)).toBe(`${B}\n${LONG}\n${C}\n`);
        expect(await made.run(BOB)).toBe(
            `${B}\n${A}\n    .lpf(800, 1)\n${C}\n`,
        );
    });

    it('asks nobody for a track that only begins like a deleted one', async () => {
        const made = await moveSession(TRACKS);
        make(made, [
            [BOB, `${B}\n`, ''],
            [BOB, 'd:', `${C}\nd:`],
            [CY, 'g3', 'a3'],
        ]);
        expect((await made.agree(CY)).edits).toEqual([]);
        expect((await made.agree(BOB)).edits).toEqual([]);
    });
});

describe('a track moved past one that someone changed', () => {
    it.each([
        ['changes a value in', "'c2'", "'c9'", 'a'],
        ['adds a method to', "'c2')", "'c2').amp(3)", 'a'],
        ['renames', 'a:', 'x:', 'x'],
    ])(
        'plays in one place where someone else %s it',
        async (_, was, written, name) => {
            for (const who of [BOB, CY]) {
                const { agree, change, move, run } = await moveSession(TRACKS);
                change('e4', 'g4');
                move(A, 1);
                change(was, written, CY);
                const { edits, source } = await agree(who);
                const [other, statement] =
                    who === BOB ? [CY, name] : [BOB, 'a'];
                expect(edits).toEqual([{ peerId: other, statement }]);
                const moved = A.replace(was, written);
                expect(source).toBe([B, moved, D, ''].join('\n'));
                expect(await run(ANN)).toBe(source!.replace('e4', 'g4'));
            }
        },
    );

    it('is what an update asks for that has a line on the track above', async () => {
        const { add, agree, move } = await moveSession(TRACKS);
        add(B, '\n    .amp(3)', CY);
        move(B, 1);
        expect(await agree(CY)).toEqual({
            edits: [{ peerId: BOB, statement: 'b' }],
            source: [A, '    .amp(3)', B, D, ''].join('\n'),
        });
    });

    it('plays in one place where someone else adds a line below it', async () => {
        const { add, agree, change, move } = await moveSession(TRACKS);
        change('e4', 'g4');
        move(A, 1);
        add(A, '\n    .amp(3)', CY);
        expect(await agree(CY)).toEqual({
            edits: [{ peerId: BOB, statement: 'a' }],
            source: [B, A, '    .amp(3)', D, ''].join('\n'),
        });
    });
});
