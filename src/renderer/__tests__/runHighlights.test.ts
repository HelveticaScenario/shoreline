// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import { describe, expect, test } from 'vitest';
import { formatShorelineText } from '../../lsp/formatting';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { replaceModelText } from '../session/yjsModelOps';
import { lines, playing, poll, scoped, sine, followRuns } from './playedRun';

followRuns();

const RUN =
    'bass: $saw($cycle($("c2 e2 g2")))\nlead: $sine($cycle($("c5 d5")))';

describe.each(['run', 'reload'] as const)(
    'text that differs at the %s',
    (when) => {
        test.each([
            [
                'a format that changes quotes',
                RUN.replaceAll('"', "'"),
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
            [
                'one step edited',
                RUN.replace('g2', 'a2'),
                ['c2', 'e2', 'c5', 'd5'],
            ],
            [
                'a step written inside another',
                RUN.replace('e2', 'es2'),
                ['c2', 'g2', 'c5', 'd5'],
            ],
            [
                'a track that does not parse',
                RUN.replace(')))\n', '))\n'),
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
            [
                'tracks that changed places',
                RUN.split('\n').reverse().join('\n'),
                ['c5', 'd5', 'c2', 'e2', 'g2'],
            ],
            [
                'a track with the same notes in place of another',
                RUN.replace('bass:', 'pad:'),
                ['c5', 'd5'],
            ],
            [
                'a comment above and a mute',
                `// "c2 e2 g2"\n_${RUN}`,
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
        ])('%s leaves the other steps highlighted', async (_, live, steps) => {
            expect((await playing(RUN, live, when)).shown).toEqual(steps);
        });
    },
);

test('a number that takes the place of a pattern is not highlighted', async () => {
    const { shown } = await playing("a: $saw($cycle($('1')))", 'a: $saw(1)');
    expect(shown).toEqual([]);
});

describe('a step partly written as a value', () => {
    test.each([
        [
            'of a named string',
            "const o = '4'\na: $saw($cycle($(`c${o} e4`)))",
            ['c${o}', 'e4'],
        ],
        [
            'of a named number',
            'const o = 4\na: $saw($cycle($(`c${o} e4`)))',
            ['c${o}', 'e4'],
        ],
        [
            'worked out',
            'a: $saw($cycle($(`c${1 + 3} e4`)))',
            ['c${1 + 3}', 'e4'],
        ],
        [
            'inside a named template',
            "const o = '4'\nconst p = `c${o} d4`\na: $saw($cycle($(`${p} e4`)))",
            ['c${o}', 'd4', 'e4'],
        ],
        [
            'at its start',
            "const r = 'c'\na: $saw($cycle($(`g4 ${r}4 e4`)))",
            ['g4', '${r}4', 'e4'],
        ],
        [
            'as two named strings',
            "const r = 'c'\nconst o = '4'\na: $saw($cycle($(`${r}${o} e4`)))",
            ['${r}${o}', 'e4'],
        ],
        [
            'as a named string and a named number',
            "const r = 'c'\nconst o = 4\na: $saw($cycle($(`${r}${o} e4`)))",
            ['${r}${o}', 'e4'],
        ],
        [
            'as one letter of a name',
            "const n = 'c'\na: $saw($cycle($(`${n[0]}4 e4`)))",
            ['${n[0]}4', 'e4'],
        ],
        [
            'and nothing else, worked out',
            'a: $saw($cycle($(`${1 + 3} 2`)))',
            ['${1 + 3}', '2'],
        ],
        [
            'and nothing else, of a named number',
            'const n = 4\na: $saw($cycle($(`${n} 2`)))',
            ['${n}', '2'],
        ],
        [
            'before a value that starts the next step',
            "const rest = ' e4'\na: $saw($cycle($(`c4${rest}`)))",
            ['e4', 'c4'],
        ],
        [
            'beside values that give no text',
            "const no = ''\na: $saw($cycle($(`${no}c4${no} ${no}e4`)))",
            ['c4', 'e4'],
        ],
    ])('%s is highlighted', async (_, source, steps) => {
        expect((await playing(source)).shown).toEqual(steps);
    });

    test('keeps its highlight when spaces in the value change', async () => {
        const { edit } = await playing('a: $saw($cycle($(`c${1+3} e4`)))');
        expect(await edit('1+3', '1 + 3')).toEqual(['c${1 + 3}', 'e4']);
    });
});

describe('a step edited while it plays', () => {
    test.each([
        ['changed at its start', 'c2', 'd2'],
        ['changed at its end', 'c2', 'c3'],
        ['written into', 'c2', 'cs2'],
        ['typed onto its end', 'c2', 'c25'],
        ['typed onto its start', 'c2', 'bc2'],
        ['deleted', 'c2 ', ''],
    ])('%s loses its highlight until an undo', async (_, was, text) => {
        const { edit, undo } = await playing(RUN);
        expect(await edit(was, text)).toEqual(['e2', 'g2', 'c5', 'd5']);
        expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
    });

    test('stays dark when another comes to read as it did', async () => {
        const { edit } = await playing(sine('c2 g2 c2'));
        expect(await edit("c2')", "g2')")).toEqual(['c2', 'g2']);
        expect(await edit(' g2', ' c2')).toEqual(['c2']);
    });

    test('and deleted a character at a time gets its highlight back', async () => {
        const { edit, undo } = await playing(RUN);
        expect(await edit('c2 e2', '2 e2')).toEqual(['e2', 'g2', 'c5', 'd5']);
        await edit('2 e2', ' e2');
        await undo();
        expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
    });
});

describe('a file with CRLF line breaks', () => {
    test.each([
        ['', 'a: $saw($cycle($(`c4 e4\r\n  g4 b4\r\n  a4`)))'],
        [
            ' with a value in it',
            "const o = '4'\r\na: $saw($cycle($(`c${o} e4\r\n  g4 b${o}\r\n  a4`)))",
        ],
        [
            ' in a named value',
            'const p = `c4 e4\r\n  g4`\r\na: $saw($cycle($(`${p}\r\n  b4`)))',
        ],
    ])('highlights a pattern over lines%s', async (_, source) => {
        const { shown } = await playing(source);
        const withLf = await playing(source.replaceAll('\r\n', '\n'));
        expect(shown).toEqual(withLf.shown);
        expect(shown.length).toBeGreaterThan(3);
    });
});

describe('statements that call the same thing', () => {
    describe.each(['run', 'reload'] as const)('at the %s', (when) => {
        test.each([
            [
                'the first deleted',
                lines(scoped('0 1 2'), scoped('0 1 3')),
                scoped('0 1 3'),
                ['1: 0', '1: 1', '1: 3'],
            ],
            [
                'one like it put above',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 e2')),
                ['2: c2', '2: e2'],
            ],
            [
                'one like it put above, and quotes changed',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 e2').replaceAll("'", '"')),
                ['2: c2', '2: e2'],
            ],
            [
                'one of two edited',
                lines(sine('c2 e2'), sine('c2 g2')),
                lines(sine('c2 e2'), sine('c2 a2')),
                ['1: c2', '1: e2', '2: c2'],
            ],
            [
                'one like it put above and the first edited',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 b2')),
                [],
            ],
            [
                'a copy added',
                sine('c2 e2'),
                lines(sine('c2 e2'), sine('c2 e2')),
                [],
            ],
        ])('%s', async (_, source, live, steps) => {
            expect((await playing(source, live, when)).lines()).toEqual(steps);
        });
    });

    test('a deleted one lights nothing in the one left, until an undo', async () => {
        const {
            edit,
            lines: shown,
            undo,
        } = await playing(lines(sine('c2 e2'), sine('c2 g2')));
        await edit(`${sine('c2 e2')}\n`, '');
        expect(shown()).toEqual(['1: c2', '1: g2']);
        await undo();
        expect(shown()).toEqual(['1: c2', '1: e2', '2: c2', '2: g2']);
    });

    test('one written in place of a deleted one is not highlighted', async () => {
        const { edit } = await playing(sine('c2 e2'));
        expect(await edit(sine('c2 e2'), '')).toEqual([]);
        expect(await edit('', sine('c2 a2'))).toEqual([]);
    });

    test('a copy pasted above never takes the steps of the one that plays', async () => {
        const { edit, lines: shown, undo } = await playing(scoped('0 1 2'));
        await edit('', `${scoped('0 1 2')}\n`);
        expect(shown()).toEqual(['2: 0', '2: 1', '2: 2']);
        await edit(`\n${scoped('0 1 2')}`, `\n${scoped('0 1 5')}`);
        expect(shown()).toEqual(['2: 0', '2: 1']);
        await undo();
        expect(shown()).toEqual(['2: 0', '2: 1', '2: 2']);
    });
});

describe('after a rename while it plays', () => {
    test('a deleted step gets its highlight back on an undo', async () => {
        const { edit, undo } = await playing(RUN);
        const all = ['c2', 'e2', 'g2', 'c5', 'd5'];
        expect(await edit('bass', 'pad')).toEqual(all);
        expect(await edit('c2 ', '')).toEqual(['e2', 'g2', 'c5', 'd5']);
        expect(await undo()).toEqual(all);
        await edit('c2 e2', '2 e2');
        await edit('2 e2', ' e2');
        await undo();
        expect(await undo()).toEqual(all);
    });

    test('of a const, an edit leaves the steps it does not touch', async () => {
        const { edit, undo } = await playing(
            "const o = 'c2'\na: $saw($cycle($(`${o} g2 a2 b2`)))",
        );
        const all = ['c2', 'g2', 'a2', 'b2'];
        await edit('const o', 'const q');
        expect(await edit('${o}', '${q}')).toEqual(all);
        expect(await edit('g2 a2 b2', 'g a2 b2')).toEqual(['c2', 'a2', 'b2']);
        expect(await undo()).toEqual(all);
        expect(await edit('g2 a2', 'x x')).toEqual(['c2', 'b2']);
        expect(await undo()).toEqual(all);
    });
});

test('a value used twice in a pattern gets its highlights back on an undo', async () => {
    const { edit, undo } = await playing(
        "const p = 'c2'\na: $saw($cycle($(`${p} ${p}`)))",
    );
    expect(await edit('c2', 'd2')).toEqual([]);
    expect(await undo()).toEqual(['c2', 'c2']);
});

test.each([
    [
        'the first value holds the text between two',
        "a: $saw($cycle($(`${['c3', 'c4', 'e4'].join(' ')} c4 ${['g4', 'e4'].join(' ')}`)))",
        [],
    ],
    [
        'and text follows the last value',
        "a: $saw($cycle($(`g3 ${['c3', 'c4'].join(' ')} ${['g4', 'e4'].join(' ')} c4`)))",
        ['g3', 'c4'],
    ],
    [
        'escapes are longer than what they give',
        "a: $saw($cycle($('0\\n\\n0 0 0')))",
        [],
    ],
])('a step is dark where its place is unsure: %s', async (_, source, steps) => {
    expect((await playing(source)).shown).toEqual(steps);
});

describe.each(['run', 'reload'] as const)(
    'a patch formatted before the %s',
    (when) => {
        test.each([
            [
                'a number without a zero',
                lines(`${sine('c2 e2')}.amp(.5)`, `${sine('c2 g2')}.amp(.5)`),
            ],
            [
                'a quoted key',
                lines(
                    `${sine('c2 e2')}.scope({'timebase': 100})`,
                    `${sine('c2 g2')}.scope({'timebase': 100})`,
                ),
            ],
        ])('keeps its highlights through %s', async (_, source) => {
            const formatted = await formatShorelineText(
                source,
                resolvePrettierOptions({}),
            );
            expect(formatted).not.toBe(source);
            const run = await playing(source, formatted, when);
            expect(run.lines()).toEqual(['1: c2', '1: e2', '2: c2', '2: g2']);
        });
    },
);

describe('an edit that writes several statements anew', () => {
    const SONG = lines(
        "b: $saw($cycle($('c2 g2')))",
        "a: $saw($cycle($('c2 e2')))",
    );
    const SORTED = SONG.split('\n').sort().join('\n');
    const [B, A] = SONG.split('\n');

    /** The highlights once the text is `next`, by one edit or by few. */
    async function rewritten(
        was: string,
        next: string,
        how: 'replaced' | 'merged',
    ) {
        const run = await playing(was);
        if (how === 'replaced') {
            await run.edit(was, next);
        } else {
            replaceModelText(run.song.model, next, (apply) => apply());
            await poll();
        }
        return run.lines();
    }

    describe.each(['replaced', 'merged'] as const)('%s', (how) => {
        test.each([
            ['sorted', SONG, SORTED, ['1: c2', '1: e2', '2: c2', '2: g2']],
            [
                'sorted over a long line that repeats a note',
                lines("b: $saw($cycle($('c2 c2 c2 c2')))", 'a: $saw(1)'),
                lines('a: $saw(1)', "b: $saw($cycle($('c2 c2 c2 c2')))"),
                ['2: c2', '2: c2', '2: c2', '2: c2'],
            ],
            [
                'unnamed ones swapped',
                lines(sine('c2 g2'), sine('c2 e2')),
                lines(sine('c2 e2'), sine('c2 g2')),
                ['1: c2', '1: e2', '2: c2', '2: g2'],
            ],
            [
                'one like it put above',
                sine('c2 g2'),
                lines(sine('c2 e2'), sine('c2 g2')),
                ['2: c2', '2: g2'],
            ],
            ['the last deleted', SONG, B, ['1: c2', '1: g2']],
            ['the first deleted', SONG, A, ['1: c2', '1: e2']],
            [
                'one deleted and a new name put in its place',
                SONG,
                lines("d: $sine($cycle($('c2 a2')))", A),
                ['2: c2', '2: e2'],
            ],
        ])('%s', async (_, was, next, steps) => {
            expect(await rewritten(was, next, how)).toEqual(steps);
        });
    });

    test('leaves a dark step dark where another statement plays it', async () => {
        const { edit, lines: shown } = await playing(SONG);
        await edit('c2', 'd2');
        const edited = SONG.replace('c2', 'd2');
        await edit(edited, edited.split('\n').sort().join('\n'));
        expect(shown()).toEqual(['1: c2', '1: e2', '2: g2']);
        await edit('a:', 'a :');
        expect(shown()).toEqual(['1: c2', '1: e2', '2: g2']);
    });
});

test('one name changed throughout keeps every highlight', async () => {
    const statement = (name: string, notes: string) =>
        `$sine($cycle($(\`\${${name}} ${notes}\`)))`;
    const patch = (name: string) =>
        lines(
            `const ${name} = 'c2'`,
            statement(name, 'e2'),
            statement(name, 'g2'),
        );
    const run = await playing(patch('o'));
    replaceModelText(run.song.model, patch('root'), (apply) => apply());
    await poll();
    expect(run.lines()).toEqual(['1: c2', '1: c2', '2: e2', '3: g2']);
});

test('a line break typed inside a statement keeps its highlights', async () => {
    const { edit } = await playing(lines(sine('c2 e2'), sine('c2 g2')));
    const all = ['c2', 'e2', 'c2', 'g2'];
    expect(await edit('$cycle', '\n  $cycle')).toEqual(all);
    expect(await edit('c2 e2', 'c2\n\ne2')).not.toContain('g2 e2');
});

describe('a statement with an edited step', () => {
    test.each([
        ['deleted', `${RUN.split('\n')[0].replace('c2', 'd2')}\n`],
        ['emptied', 'd2 e2 g2'],
    ])(
        '%s and put back lights the steps that were not edited',
        async (_, was) => {
            const { edit, undo } = await playing(RUN);
            await edit('c2', 'd2');
            expect(await edit(was, '')).toEqual(['c5', 'd5']);
            expect(await undo()).toEqual(['e2', 'g2', 'c5', 'd5']);
            expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
        },
    );

    test('cut and pasted below lights them there', async () => {
        const { edit } = await playing(`${RUN}\n`);
        await edit('c2', 'd2');
        const [bass, lead] = RUN.replace('c2', 'd2').split('\n');
        await edit(`${bass}\n`, '');
        expect(await edit(`${lead}\n`, `${lead}\n${bass}\n`)).toEqual([
            'c5',
            'd5',
            'e2',
            'g2',
        ]);
    });
});
