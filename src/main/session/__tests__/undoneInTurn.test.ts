import { describe, expect, it } from 'vitest';
import {
    ANN_REDOES,
    ANN_UNDOES,
    bare,
    begin,
    BEN_REDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
    type Undo,
} from './undoneSteps';

const OPTIONS = "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })\n";
const ADDED: readonly Edit[] = [
    ['ann', "'c2'||", ', { fm: 1 }'],
    ['ben', 'fm: 1||', ', sync: 2'],
];

endEach();

describe.each([
    ['typed', true],
    ['pasted', false],
])('code that is %s', (_, isTyped) => {
    const all = (steps: readonly (Edit | Undo)[]) => makeAll(steps, isTyped);

    describe.each<[string, readonly Undo[]]>([
        ['Ann', [ANN_UNDOES, BEN_UNDOES]],
        ['Ben', [BEN_UNDOES, ANN_UNDOES]],
    ])('and undone by both, %s first,', (__, undos) => {
        it.each<[string, readonly Edit[]]>([
            [
                OPTIONS,
                [
                    ['ben', 'fm: 1|, sync: 2|', ''],
                    ['ann', "'c2'|, { fm: 1, shape: 3 }|", ''],
                ],
            ],
            [
                "a: $saw('c2', { fm: 1, sync: 2 })\n",
                [
                    ['ben', 'fm: 1|, sync: 2|', ''],
                    ['ann', "'c2'|, { fm: 1 }|", ''],
                ],
            ],
            [
                "a: $saw('c2', { fm: 1, sync: 2 })\n",
                [
                    ['ann', 'fm: 1|, sync: 2|', ''],
                    ['ben', '{ |fm: 1| }', ''],
                ],
            ],
            ["a: $saw('c2')\n", ADDED],
        ])('leaves %s to play', async (playing, edits) => {
            await begin(playing);
            all(edits);
            all(undos);
            expect(bare(sim.docText())).toBe(bare(playing));
            for (const who of ['ann', 'ben']) {
                const { needs, source } = sim.preview(who);
                expect([bare(source ?? ''), needs]).toEqual([
                    bare(playing),
                    [],
                ]);
            }
        });

        it.each<[string, readonly Undo[]]>([
            ['Ann', [ANN_REDOES, BEN_REDOES]],
            ['Ben', [BEN_REDOES, ANN_REDOES]],
        ])('is each their own once redone, %s first', async (___, redos) => {
            await begin("a: $saw('c2')\n");
            all(ADDED);
            all([...undos, ...redos]);
            expect(bare(sim.docText())).toBe("a:$saw('c2',{fm:1,sync:2})");
            expect(sim.claimOwners()).toEqual({
                'track:a::saw.fm': 'ann',
                'track:a::saw.sync': 'ben',
            });
        });
    });

    const added = "a: $saw('c2')\n";
    it.each<
        [
            what: string,
            playing: string,
            steps: readonly (Edit | Undo)[],
            text: string,
            anns: string,
            bens: string,
        ]
    >([
        [
            'options are back beside a new one',
            OPTIONS,
            [
                ['ann', "'c2'|, { fm: 1, sync: 2, shape: 3 }|", ''],
                ['ben', "'c2'||", ', { pw: 4 }'],
                ANN_UNDOES,
            ],
            "a: $saw('c2', { pw: 4, fm: 1, sync: 2, shape: 3 })",
            "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })",
            'saw.pw',
        ],
        [
            'options are back beside one with a new value',
            OPTIONS,
            [
                ['ann', "'c2'|, { fm: 1, sync: 2, shape: 3 }|", ''],
                ['ben', "'c2'||", ', { fm: 4 }'],
                ANN_UNDOES,
            ],
            "a: $saw('c2', { fm: 4, sync: 2, shape: 3 })",
            "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })",
            'saw.fm',
        ],
        [
            'options are gone again beside a new one',
            OPTIONS,
            [
                ['ann', "'c2'|, { fm: 1, sync: 2, shape: 3 }|", ''],
                ['ben', "'c2'||", ', { pw: 4 }'],
                ANN_UNDOES,
                ANN_REDOES,
            ],
            "a: $saw('c2', { pw: 4 })",
            "a: $saw('c2')",
            'saw.pw',
        ],
        [
            'new options are back beside newer ones',
            added,
            [
                ['ann', "'c2'||", ', { fm: 1, shape: 2 }'],
                ANN_UNDOES,
                ['ben', "'c2'||", ', { sync: 3 }'],
                ANN_REDOES,
            ],
            "a: $saw('c2', { sync: 3, fm: 1, shape: 2 })",
            "a: $saw('c2', { fm: 1, shape: 2 })",
            'saw.sync',
        ],
        [
            'a track that has an option of someone else goes',
            added,
            [
                ['ann', "'c2')\n||", "c: $tri('g2')\n"],
                ['ben', "'g2'||", ', { fm: 1 }'],
                ANN_UNDOES,
            ],
            "a: $saw('c2')\nc: $tri('g2', { fm: 1 })",
            "a: $saw('c2')",
            'track:c',
        ],
        [
            'options with a new value of someone else are back',
            OPTIONS,
            [
                ['ben', 'sync: |2|', '5'],
                ['ann', "'c2'|, { fm: 1, sync: 5, shape: 3 }|", ''],
                ANN_UNDOES,
            ],
            "a: $saw('c2', { fm: 1, sync: 5, shape: 3 })",
            "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })",
            'saw.sync',
        ],
        [
            'an option is back where it was, and another moves past it',
            "a: $saw('c2', { gate: 1, pw: 2 })\n",
            [
                ['ben', 'gate: 1||', ', fm: 3, fmMode: 4'],
                ['ann', 'fm: 3, |fmMode: 4, |', ''],
                ['ann', 'gate: 1||', ', fmMode: 4'],
                ANN_UNDOES,
                ['ben', '{ |gate: 1, |', ''],
                ['ben', 'fmMode: 4, ||', 'gate: 1, '],
            ],
            "a: $saw('c2', { fm: 3, fmMode: 4, gate: 1, pw: 2 })",
            "a: $saw('c2', { gate: 1, pw: 2 })",
            'saw.fmMode',
        ],
        [
            'a module that was moved, then changed, stays',
            "a: $saw('c2').lpf(200).hpf(300)\n",
            [
                ['ann', "'c2')|.lpf(200)|", ''],
                ['ann', '.hpf(300)||', '.lpf(200)'],
                ['ben', 'lpf(|2|', '5'],
                ANN_UNDOES,
            ],
            "a: $saw('c2').hpf(300).lpf(500)",
            "a: $saw('c2').lpf(200).hpf(300)",
            'track:a::order',
        ],
    ])('and undone: %s', async (__, playing, steps, text, anns, bens) => {
        await begin(playing);
        all(steps);
        expect(bare(sim.docText())).toBe(bare(text));
        const { needs, source } = sim.preview('ann');
        expect([bare(source ?? ''), needs]).toEqual([bare(anns), []]);
        const held = Object.entries(sim.claimOwners());
        expect(held).toContainEqual([expect.stringContaining(bens), 'ben']);
    });

    it.each<[what: string, place: string, text: string, both: string]>([
        ['before theirs', 'sync: 3, ||fm', 'pw: 4, ', 'sync: 3, pw: 4, fm: 1'],
        ['after theirs', 'fm: 1||', ', pw: 4', 'sync: 3, fm: 1, pw: 4'],
        ['of its own', 'sync: |3|', '4', 'sync: 4, fm: 1'],
    ])(
        'brings all back in one object, with a change %s',
        async (__, place, more, both) => {
            await begin(added);
            all([
                ['ben', "'c2'||", ', { fm: 1 }'],
                ['ann', '||fm: 1', 'sync: 3, '],
            ]);
            sim.peer('ann').undo.stopCapturing();
            const own = both.replace(/, fm: 1|fm: 1, /, '');
            all([['ann', place, more], ANN_UNDOES, ANN_UNDOES, BEN_UNDOES]);
            expect(bare(sim.docText())).toBe(bare(added));
            all([ANN_REDOES, ANN_REDOES]);
            expect(bare(sim.docText())).toBe(
                bare(added.replace(')', `, { ${own} })`)),
            );
            all([BEN_REDOES]);
            expect(bare(sim.docText())).toBe(
                bare(added.replace(')', `, { ${both} })`)),
            );
            expect(bare(sim.preview('ann').source ?? '')).toBe(
                bare(added.replace(')', `, { ${own} })`)),
            );
        },
    );

    it('puts a line back that plays, above two that others delete', async () => {
        const [a, b, c] = ["a: $saw('c2')", 'b: $noise()', "c: $tri('g2')"];
        await begin([a, b, c].join('\n'));
        all([
            ['ann', `|\n${b}|`, ''],
            ['ben', `|\n${c}|`, ''],
        ]);
        sim.editAt('host', 0, a.length, '');
        await sim.run('host');
        sim.peer('host').undoStep();
        expect(sim.docText()).toBe(a);
        const { source } = await sim.run('host');
        expect(source).toBe([a, b, c].join('\n'));
    });

    it.each<[string, readonly Edit[], readonly Edit[], string]>([
        [
            'past an option of their own',
            [
                ['ben', 'fm: |1|', '9'],
                ['ann', '||sync', 'shape: 3, '],
            ],
            [
                ['ann', '|fm: 9,\n    |', ''],
                ['ann', 'shape: 3||', ', fm: 9'],
            ],
            'fm: 1,\n    shape: 3, sync: 2',
        ],
        [
            'beside a new option of whoever changed it',
            [
                ['ben', '||fm', 'shape: 3, '],
                ['ben', 'sync: |2|', '9'],
            ],
            [
                ['ann', '|sync: 9,\n|', ''],
                ['ann', '||fm', 'sync: 9, '],
            ],
            'fm: 1,\n    sync: 2',
        ],
        [
            'past a new option of whoever changed it',
            [
                ['ben', 'fm: |1|', '9'],
                ['ben', '||fm', 'shape: 3, '],
                ['ann', '||sync', 'pw: 4, '],
            ],
            [
                ['ann', '|fm: 9,\n    |', ''],
                ['ann', '||shape', 'fm: 9, '],
            ],
            'fm: 1,\n    pw: 4, sync: 2',
        ],
    ])('gives a value back moved %s', async (__, edits, moves, options) => {
        const patch = "a: $saw('c2', {\n    fm: 1,\n    sync: 2,\n})\n";
        await begin(patch);
        all(edits);
        const text = sim.docText();
        sim.peer('ann').undo.stopCapturing();
        all([...moves, ANN_UNDOES]);
        expect(sim.docText()).toBe(text);
        const { source } = await sim.run('ann');
        expect(source).toBe(patch.replace('fm: 1,\n    sync: 2', options));
    });

    it('leaves an option that they moved theirs, with the value that they moved', async () => {
        await begin("a: $saw('c2', { fm: 1, sync: 2 })\n");
        all([
            ['ben', '||fm', 'shape: 3, '],
            ['ben', 'fm: |1|', '9'],
            ['ann', '|fm: 9, |', ''],
            ['ann', '||shape', 'fm: 9, '],
        ]);
        sim.peer('ann').undo.stopCapturing();
        all([['ann', 'fm: |9|', '7'], ANN_UNDOES]);
        const { source } = await sim.run('ben');
        expect(source).toBe("a: $saw('c2', { shape: 3, fm: 1, sync: 2 })\n");
        const { source: anns } = await sim.run('ann');
        expect(anns).toBe("a: $saw('c2', { fm: 9, shape: 3, sync: 2 })\n");
    });
});
