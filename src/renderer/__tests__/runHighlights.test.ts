// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import { describe, expect, test } from 'vitest';
import { formatShorelineText } from '../../lsp/formatting';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { replaceModelText } from '../session/yjsModelOps';
import { followRuns, lines, playing, poll, scoped, sine } from './playedRun';

followRuns();

const RUN =
    'bass: $saw($cycle($("c2 e2 g2")))\nlead: $sine($cycle($("c5 d5")))';

describe('a text that differs from the one that ran', () => {
    test.each([
        [
            'a format that changes quotes',
            RUN.replaceAll('"', "'"),
            ['c2', 'e2', 'g2', 'c5', 'd5'],
        ],
        ['one step edited', RUN.replace('g2', 'a2'), ['c2', 'e2', 'c5', 'd5']],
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
        expect((await playing(RUN, live)).shown).toEqual(steps);
    });
});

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

    test.each([
        ['spaces', '1+3', '1 + 3'],
        ['quotes', '["4"][0]', "['4'][0]"],
    ])(
        'keeps its highlight when %s in the value change',
        async (_, was, value) => {
            const { edit } = await playing(
                `a: $saw($cycle($(\`c\${${was}} e4\`)))`,
            );
            expect(await edit(was, value)).toEqual([`c\${${value}}`, 'e4']);
        },
    );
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

    describe('loses its highlight until an undo', () => {
        const NUMBERS = 'a: $saw($cycle($(`0 1 2`)))';
        const joined = ['#', '^', '%', '.', '-', '${n}'];

        test.each(joined)('with %s typed in front of it', async (text) => {
            const { typeBefore, undo } = await playing(NUMBERS);
            expect(await typeBefore('1', text)).toEqual(['0', '2']);
            expect(await undo()).toEqual(['0', '1', '2']);
        });

        test.each(joined)('with %s typed behind it', async (text) => {
            const { edit, undo } = await playing(NUMBERS);
            expect(await edit('1', `1${text}`)).toEqual(['0', '2']);
            expect(await undo()).toEqual(['0', '1', '2']);
        });
    });

    test('and deleted before it plays gets its highlight once typed back', async () => {
        const { edit, shown } = await playing(RUN, RUN.replace('c2 ', ''));
        expect(shown).toEqual(['e2', 'g2', 'c5', 'd5']);
        expect(await edit('e2 g2', 'c2 e2 g2')).toEqual([
            'c2',
            'e2',
            'g2',
            'c5',
            'd5',
        ]);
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

describe('a pattern that repeats a step', () => {
    const ROWS = ['x ~ x ~', 'x ~ x x', 'x ~ x ~'];
    const drums = (...rows: string[]) =>
        `a: $saw($cycle($(\`${rows.join('\n  ')}\`)))`;
    const row = (line: number, text: string) =>
        text.split(' ').map((step) => `${line}: ${step}`);

    test('keeps the steps of every other row when one is deleted', async () => {
        const { edit, lines: shown } = await playing(drums(...ROWS));
        await edit(`${ROWS[1]}\n  `, '');
        expect(shown()).toEqual([...row(1, ROWS[0]), ...row(2, ROWS[2])]);
    });

    test.each([
        ['above', '$(`', [2, 3, 4]],
        ['between two', `${ROWS[0]}\n  `, [1, 3, 4]],
    ])('keeps every step when a row is written %s', async (_, after, at) => {
        const { edit, lines: shown } = await playing(drums(...ROWS));
        await edit(after, `${after}x x ~ x\n  `);
        expect(shown()).toEqual(ROWS.flatMap((text, i) => row(at[i], text)));
    });

    test('keeps every step when another line is edited at once', async () => {
        const { editAll } = await playing(
            lines("kick: $saw($cycle($('x x x x x')))", `${sine('c2')}.amp(1)`),
        );
        const all = ['x', 'x', 'x', 'x', 'x', 'c2'];
        expect(await editAll(["$('", "$('~ "], ['amp(1)', 'amp(2)'])).toEqual(
            all,
        );
        expect(await editAll(['~ ', ''], ['amp(2)', 'amp(3)'])).toEqual(all);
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
            'both of two edited',
            lines(sine('c2 e2'), sine('c2 g2')),
            lines(sine('c2 a2'), sine('c2 b2')),
            [],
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
        expect((await playing(source, live)).lines()).toEqual(steps);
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

    test('one cut and pasted below another lights there', async () => {
        const [a, b] = [sine('c2 e2'), sine('c2 g2')];
        const { edit, lines: shown } = await playing(lines(a, b));
        await edit(`${a}\n`, '');
        await edit("g2')))", `g2')))\n${a}`);
        expect(shown()).toEqual(['1: c2', '1: g2', '2: c2', '2: e2']);
    });

    test('a copy pasted below never takes the steps of one edited after', async () => {
        const { edit, undo } = await playing(sine('a2'));
        expect(await edit("')))", `')))\n${sine('a2')}`)).toEqual(['a2']);
        expect(await edit('a2', 'a 2')).toEqual([]);
        expect(await undo()).toEqual(['a2']);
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

    test('a copy above one deleted after an edit stays dark until it is back', async () => {
        const copy = sine('c2 e2');
        const edited = `${copy}.amp(2)`;
        const { edit, lines: shown, undo } = await playing(copy);
        await edit('', `${copy}\n`);
        await edit(`\n${copy}`, `\n${edited}`);
        expect(await edit(`\n${edited}`, '')).toEqual([]);
        await undo();
        expect(shown()).toEqual(['2: c2', '2: e2']);
        expect(await edit(`\n${edited}`, '')).toEqual([]);
        await edit('', `${edited}\n`);
        expect(shown()).toEqual(['1: c2', '1: e2']);
    });
});

describe('two unnamed statements that call the same thing', () => {
    const PAIR = lines(`${sine('c2 e2')}.amp(1)`, `${sine('c2 g2')}.amp(2)`);
    const all = ['1: c2', '1: e2', '2: c2', '2: g2'];

    test('keep their highlights when both are edited at once', async () => {
        const { editAll, lines: shown } = await playing(PAIR);
        await editAll(['amp(1)', 'amp(3)'], ['amp(2)', 'amp(4)']);
        expect(shown()).toEqual(all);
        await editAll(['.amp(3)', '.lpf(300)'], ['.amp(4)', '.lpf(300)']);
        expect(shown()).toEqual(all);
    });

    test('keep them when one is edited and the other put on two lines', async () => {
        const { editAll, lines: shown } = await playing(PAIR);
        await editAll(['.amp(1)', '\n  .amp(1)'], ['g2', 'a2']);
        expect(shown()).toEqual(['1: c2', '1: e2', '3: c2']);
    });
});

describe('text that does not parse for a while', () => {
    const all = ['c2', 'e2', 'g2', 'c5', 'd5'];

    test.each([
        ['a comment', '// loud\n'],
        ['a comment over lines', '/*\nloud\n*/\n'],
        ['a const', 'const x = `\n`\n'],
        ['a track', "pad: $saw(\n  $cycle($('e4')),\n)\n"],
    ])('%s typed in front of a track keeps its highlights', async (_, text) => {
        const run = await playing(RUN);
        expect(await run.typeBefore('lead', text)).toEqual(all);
        const edited = await playing(RUN);
        await edited.edit('c5', 'c6');
        await edited.edit('lead', 'pad');
        expect(await edited.typeBefore('pad', text)).toEqual(
            all.filter((step) => step !== 'c5'),
        );
    });

    test('a track commented out and brought back keeps its highlights', async () => {
        const { edit } = await playing(RUN);
        await edit('lead', '// lead');
        await edit('bass', '\nbass');
        expect(await edit('// lead', 'lead')).toEqual(all);
    });

    test('a quote taken away and put back keeps its highlights', async () => {
        const { edit } = await playing(RUN);
        await edit('d5"', 'd5');
        expect(await edit('bass', '\nbass')).toEqual(all);
        expect(await edit('d5', 'd5"')).toEqual(all);
    });

    test('a line break typed inside a quoted pattern keeps every highlight', async () => {
        const { edit } = await playing(RUN);
        expect(await edit(' e2', '\n e2')).toEqual(all);
    });

    test('a quote and a line break undone keep every highlight', async () => {
        const { edit, undo } = await playing(RUN);
        await edit('lead', '`lead');
        await edit('`lead', '`\nlead');
        await undo();
        expect(await undo()).toEqual(all);
    });

    test('a line written anew with a comment mark, then without, keeps its highlights', async () => {
        const track = `a: ${sine('g2 e2 e2')}`;
        const { edit } = await playing(track);
        await edit(track, `// ${track}`);
        expect(await edit(`// ${track}`, track)).toEqual(['g2', 'e2', 'e2']);
    });

    test('a track commented out lights only its own steps', async () => {
        const song = lines(sine('c5 d5'), sine('a2 a2 e2'));
        const { edit } = await playing(song);
        const commented = song.replace('\n', '\n// ');
        expect(await edit(song, commented)).toEqual(['c5', 'd5']);
    });

    test('a track commented out never lights one that takes its place', async () => {
        const [a, b] = [`a: ${sine('c2 g2')}`, `b: ${sine('e2 g2')}`];
        const { edit, lines: shown } = await playing(lines(a, b));
        await edit('b:', '// b:');
        await edit(lines(a, `// ${b}`), lines(`// ${b}`, a));
        expect(shown()).toEqual(['2: c2', '2: g2']);
    });

    test('a track commented out never lights one written over it', async () => {
        const { edit, lines: shown } = await playing(RUN);
        await edit('lead', '// lead');
        const [bass, lead] = RUN.replace('lead', '// lead').split('\n');
        const pad = 'padding: $sine($cycle($("c5 a5")))';
        await edit(lines(bass, lead), lines(bass, pad, lead));
        expect(shown()).toEqual(['1: c2', '1: e2', '1: g2']);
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

describe('a statement that an edit splits', () => {
    const lead = lines('lead: $sine(', "  $cycle($('g2 c2')),", ')');
    const source = lines(lead, `b: $saw(${scoped('c3')})`);
    const all = ['g2', 'c2', 'c3'];

    test.each([
        ['a track', 'z: $saw(1)\n'],
        ['a call', "$sine($cycle($('c2 e2 a2')))\n"],
        ['a stray bracket', '  )\n'],
    ])('at %s gets its highlights back on an undo', async (_, text) => {
        const { edit, song, undo } = await playing(source);
        await edit('  $cycle', `${text}  $cycle`);
        expect(await undo()).toEqual(all);
        expect(song.text()).toBe(source);
    });

    test('a key at a time gets its highlights back once they are deleted', async () => {
        const { edit, lines: shown, song, typeBefore } = await playing(source);
        const typed = 'z: $saw(1)\n';
        await typeBefore('  $cycle', typed);
        for (let left = typed.length; left > 0; left--) {
            await edit(
                `${typed.slice(0, left)}  $cycle`,
                `${typed.slice(0, left - 1)}  $cycle`,
            );
        }
        expect(song.text()).toBe(source);
        expect(shown()).toEqual(['2: g2', '2: c2', '4: c3']);
    });

    test('as it is wrapped in a call gets its highlights back on undos', async () => {
        const wrapped = `lead: ${sine('c2 g2')}`;
        const { edit, song, typeBefore, undo } = await playing(wrapped);
        await typeBefore('$sine', '$lpf(\n');
        await edit(')))', ')),\n300)');
        for (let i = 0; i < 20 && song.text() !== wrapped; i++) {
            await undo();
        }
        expect(song.text()).toBe(wrapped);
        expect(await undo()).toEqual(['c2', 'g2']);
    });
});

test('a value used twice in a pattern gets its highlights back on an undo', async () => {
    const { edit, undo } = await playing(
        "const p = 'c2'\na: $saw($cycle($(`${p} ${p}`)))",
    );
    expect(await edit('c2', '')).toEqual([]);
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
])(
    'a patch formatted before it plays keeps its highlights: %s',
    async (_, source) => {
        const formatted = await formatShorelineText(
            source,
            resolvePrettierOptions({}),
        );
        expect(formatted).not.toBe(source);
        const run = await playing(source, formatted);
        expect(run.lines()).toEqual(['1: c2', '1: e2', '2: c2', '2: g2']);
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
                'sorted and one edited',
                SONG,
                lines(A, B.replace('g2', 'a2')),
                ['1: c2', '1: e2'],
            ],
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
            [
                'one like it put above and the first edited',
                sine('c2 g2'),
                lines(sine('c2 e2'), sine('c2 a2')),
                [],
            ],
            [
                'the first of two alike deleted and one added below',
                lines(sine('c2 g2'), sine('c2 e2')),
                lines(sine('c2 e2'), sine('a2 b2')),
                ['1: c2', '1: e2'],
            ],
            [
                'a step added above a line that repeats a note',
                lines(B, "a: $saw($cycle($('c2 c2 c2')))"),
                lines(
                    "b: $saw($cycle($('c2 g2 e2')))",
                    "a: $saw($cycle($('c2 c2 c2')))",
                ),
                ['1: c2', '1: g2', '2: c2', '2: c2', '2: c2'],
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

test.each([
    ['o', 'root'],
    ['o', 'été'],
    ['noté', 'root'],
])('%s renamed %s throughout keeps every highlight', async (was, name) => {
    const statement = (o: string, notes: string) =>
        `$sine($cycle($(\`\${${o}} ${notes}\`)))`;
    const patch = (o: string) =>
        lines(`const ${o} = 'c2'`, statement(o, 'e2'), statement(o, 'g2'));
    const run = await playing(patch(was));
    replaceModelText(run.song.model, patch(name), (apply) => apply());
    await poll();
    expect(run.lines()).toEqual(['1: c2', '1: c2', '2: e2', '3: g2']);
    const waited = await playing(patch(was), patch(name));
    expect(waited.lines()).toEqual(['2: e2', '3: g2']);
});

test('a statement put in a call at once keeps its highlights', async () => {
    const { editAll } = await playing(sine('c2 e2'));
    expect(
        await editAll(['$sine', '$lpf($sine'], ["'))", "')), 300)"]),
    ).toEqual(['c2', 'e2']);
});

test('a line break typed inside a statement keeps its highlights', async () => {
    const { edit } = await playing(lines(sine('c2 e2'), sine('c2 g2')));
    const all = ['c2', 'e2', 'c2', 'g2'];
    expect(await edit('$cycle', '\n  $cycle')).toEqual(all);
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
