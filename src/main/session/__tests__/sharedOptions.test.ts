import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

/** Code replaced where it is between two `|`, as `by`. */
type Edit = readonly [who: 'bob' | 'cy' | 'fred', at: string, by: string];

interface Case {
    readonly what: string;
    readonly playing: string;
    readonly edits: readonly Edit[];
    /** What plays once only one of them has updated, and once both have. */
    readonly bob: string;
    readonly fred: string;
    readonly both: string;
}

const NEW: Edit = ['bob', "'c'||", ', { fm: 1 }'];

const EITHER_FIRST: readonly Case[] = [
    {
        bob: "x: $saw('c', { fm: 1 })",
        both: "x: $saw('c', { fm: 1, sync: 2 })",
        edits: [NEW, ['fred', 'fm: 1||', ', sync: 2']],
        fred: "x: $saw('c', { sync: 2 })",
        playing: "x: $saw('c')",
        what: 'an option added after one in new options',
    },
    {
        bob: "x: $saw('c', { fm: 1 })",
        both: "x: $saw('c', { sync: 2, fm: 1 })",
        edits: [NEW, ['fred', '{ ||fm', 'sync: 2, ']],
        fred: "x: $saw('c', { sync: 2 })",
        playing: "x: $saw('c')",
        what: 'an option added before one in new options',
    },
    {
        bob: "x: $saw('c', {})",
        both: "x: $saw('c', { sync: 2 })",
        edits: [
            ['bob', "'c'||", ', {}'],
            ['fred', '{||}', ' sync: 2 '],
        ],
        fred: "x: $saw('c', { sync: 2 })",
        playing: "x: $saw('c')",
        what: 'an option in new options that are empty',
    },
    {
        bob: "x: $saw('c', { fm: 1 })",
        both: "x: $saw('c', { fm: 1, sync: 2 })",
        edits: [
            ['bob', '{||}', ' fm: 1 '],
            ['fred', 'fm: 1||', ', sync: 2'],
        ],
        fred: "x: $saw('c', { sync: 2 })",
        playing: "x: $saw('c', {})",
        what: 'an option after a new one in options that are empty',
    },
    {
        bob: "x: $saw('c').track({ gain: 1 })",
        both: "x: $saw('c').track({ gain: 1, pan: 2 })",
        edits: [
            ['bob', 'track(||', '{ gain: 1 }'],
            ['fred', 'gain: 1||', ', pan: 2'],
        ],
        fred: "x: $saw('c').track({ pan: 2 })",
        playing: "x: $saw('c').track()",
        what: "a track's options",
    },
    {
        bob: 'x: $mix([a])',
        both: 'x: $mix([b, a])',
        edits: [
            ['bob', '[||]', 'a'],
            ['fred', '[||a', 'b, '],
        ],
        fred: 'x: $mix([b])',
        playing: 'x: $mix([])',
        what: 'an entry before a new one in a list that is empty',
    },
    {
        bob: 'x: $mix([a, b])',
        both: 'x: $mix([b])',
        edits: [
            ['bob', 'a||', ', b'],
            ['fred', '[|a, |b', ''],
        ],
        fred: 'x: $mix([])',
        playing: 'x: $mix([a])',
        what: 'taking out the entry before a new one, with its comma',
    },
    {
        // The order that everyone sees is the order that plays.
        bob: "x: $saw('c', { sync: 2, fm: 5 })",
        both: "x: $saw('c', { sync: 2, fm: 5 })",
        edits: [
            ['bob', 'fm: |1|', '5'],
            ['fred', '|fm: 5, |', ''],
            ['fred', 'sync: 2||', ', fm: 5'],
        ],
        fred: "x: $saw('c', { sync: 2, fm: 1 })",
        playing: "x: $saw('c', { fm: 1, sync: 2 })",
        what: 'an option moved past another, which is no edit',
    },
    {
        bob: "x: $saw('c', { fmMode: 3, fm: 2, gate: 1, pw: 1 })",
        both: "x: $saw('c', { fmMode: 3, fm: 2, pw: 1 })",
        edits: [
            ['bob', 'gate: 1||', ', fm: 2'],
            ['bob', '|gate: 1, |', ''],
            ['bob', '||pw', 'gate: 1, '],
            ['fred', '|gate: 1, |', ''],
            ['bob', '||fm: 2', 'fmMode: 3, '],
        ],
        fred: "x: $saw('c', { pw: 1 })",
        playing: "x: $saw('c', { gate: 1, pw: 1 })",
        what: 'an option added where one was that has moved and is deleted',
    },
    {
        bob: "x: $saw('c', { pw: $sine('c', { fm: 7 }), gate: 1 })",
        both: "x: $saw('c', { pw: $sine('c', { fm: 7 }), gate: 1 })",
        edits: [
            ['bob', 'fm: |2|', '7'],
            ['fred', "|, pw: $sine('c', { fm: 7 })|", ''],
            ['fred', '{ ||gate', "pw: $sine('c', { fm: 7 }), "],
        ],
        fred: "x: $saw('c', { pw: $sine('c', { fm: 2 }), gate: 1 })",
        playing: "x: $saw('c', { gate: 1, pw: $sine('c', { fm: 2 }) })",
        what: 'an edit inside an option that moves',
    },
    {
        bob: "x: $saw('c', { fm: 3, pw: $sine('c', { fm: 7 }), gate: 1 })",
        both: "x: $saw('c', { fm: 3, pw: $sine('c', { fm: 7 }), gate: 1 })",
        edits: [
            ['bob', 'fm: |2|', '7'],
            ['bob', '{ ||gate', 'fm: 3, '],
            ['fred', "|, pw: $sine('c', { fm: 7 })|", ''],
            ['fred', '||gate', "pw: $sine('c', { fm: 7 }), "],
        ],
        fred: "x: $saw('c', { pw: $sine('c', { fm: 2 }), gate: 1 })",
        playing: "x: $saw('c', { gate: 1, pw: $sine('c', { fm: 2 }) })",
        what: 'an edit inside, as a new one is named',
    },
    {
        bob: "x: $saw('c', { pw: $sine('c', { fm: 2, sync: 3 }), gate: 1 })",
        both: "x: $saw('c', { pw: $sine('c', { fm: 2, sync: 3 }), gate: 1 })",
        edits: [
            ['bob', 'fm: 2||', ', sync: 3'],
            ['fred', "|, pw: $sine('c', { fm: 2, sync: 3 })|", ''],
            ['fred', '{ ||gate', "pw: $sine('c', { fm: 2, sync: 3 }), "],
        ],
        fred: "x: $saw('c', { pw: $sine('c', { fm: 2 }), gate: 1 })",
        playing: "x: $saw('c', { gate: 1, pw: $sine('c', { fm: 2 }) })",
        what: 'a new option inside one that moves',
    },
];

/** Code by what it says: its commas, but for one at the end, and no space. */
const bare = (source: string | null) =>
    source?.replace(/\s+/g, '').replace(/,(?=[)\]}])/g, '');

let sim: SessionSim;
afterEach(() => sim.dispose());

/** A session where `playing` plays, and `edits` are made, by key or at once. */
async function edited(
    playing: string,
    edits: readonly Edit[],
    isTyped: boolean,
): Promise<void> {
    sim = createSessionSim({
        guestPeerIds: ['bob', 'cy', 'fred'],
        hostPeerId: 'host',
        initialSource: `const [a, b] = [$noise(), $sine('c')]\n${playing}\n`,
        schemas: schemasJson as unknown as ModuleSchema[],
        undoCaptureTimeout: Number.POSITIVE_INFINITY,
    });
    await sim.run('host');
    for (const [who, at, by] of edits) {
        write(who, at, by, isTyped);
    }
}

function write(who: string, at: string, by: string, isTyped: boolean): void {
    const [before, code, after] = at.split('|');
    const text = sim.docText();
    const start =
        text.indexOf(before + code + after, text.indexOf('x: ')) +
        before.length;
    sim.peer(who).undo.stopCapturing();
    if (!isTyped) {
        sim.editAt(who, start, code.length, by);
        return;
    }
    for (let i = code.length - 1; i >= 0; i--) {
        sim.editAt(who, start + i, 1, '');
    }
    Array.from(by).forEach((key, i) => sim.editAt(who, start + i, 0, key));
}

/** The track in a patch, by what it says. */
const track = (source: string | null) =>
    bare(source?.slice(source.indexOf('x: ')) ?? null);

const shown = () => sim.docText().split('\n')[1];

describe.each([
    ['typed', true],
    ['pasted', false],
])('entries that two performers write, %s', (_, isTyped) => {
    describe.each(EITHER_FIRST)(
        '$what',
        ({ bob, both, edits, fred, playing }) => {
            it.each([
                ['bob', 'fred', bob],
                ['fred', 'bob', fred],
            ])(
                'plays as whose it is when %s goes first',
                async (one, other, first) => {
                    await edited(playing, edits, isTyped);
                    expect(track((await sim.run(one)).source)).toBe(
                        bare(first),
                    );
                    expect(track((await sim.run(other)).source)).toBe(
                        bare(both),
                    );
                    expect(sim.claimOwners()).toEqual({});
                },
            );
        },
    );

    it('need the one of the same name to be out first', async () => {
        const edits: readonly Edit[] = [
            ['bob', '|fm: 1, |', ''],
            ['fred', 'sync: 2||', ', fm: 3'],
        ];
        await edited("x: $saw('c', { fm: 1, sync: 2 })", edits, isTyped);
        const plays = (who: string) => track(sim.preview(who).source);
        expect(plays('bob')).toBe("x:$saw('c',{sync:2})");
        expect(sim.preview('fred').needs).toMatchObject([{ author: 'bob' }]);
        expect(plays('fred')).toBe("x:$saw('c',{sync:2,fm:3})");
    });

    it('are one edit in a function of the patch', async () => {
        const playing = 'const f = (n, o) => $sine(n)\nx: f(1)';
        const edits: readonly Edit[] = [
            ['bob', 'f(1||', ', { a: 1 }'],
            ['fred', 'a: 1||', ', b: 2'],
        ];
        await edited(playing, edits, isTyped);
        expect(sim.preview('bob').source).toContain('x: f(1)\n');
        expect(sim.preview('fred').source).toContain('f(1, { a: 1, b: 2 })');
    });

    it('are moved by whoever moves them in a function of the patch', async () => {
        const playing = "const f = (o) => $saw('c')\nx: f({ fm: 1, sync: 2 })";
        const edits: readonly Edit[] = [
            ['fred', '|fm: 1, |', ''],
            ['fred', 'sync: 2||', ', fm: 1'],
        ];
        await edited(playing, edits, isTyped);
        const plays = (who: string) => track(sim.preview(who).source);
        expect(plays('fred')).toBe('x:f({sync:2,fm:1})');
        expect(plays('bob')).toBe('x:f({fm:1,sync:2})');
    });
});

it.each<[where: string, edits: readonly Edit[], bobs: string, freds: string]>([
    [
        'past one of theirs',
        [
            ['bob', 'fm: 4||', ', pw: 5'],
            ['fred', 'sync: 2||', ', shape: 3'],
            ['fred', '|fm: 4, |', ''],
            ['fred', 'sync: 2||', ', fm: 4'],
        ],
        'sync:2,fm:4,pw:5',
        'sync:2,fm:1,shape:3',
    ],
    [
        'right before one of theirs, from right after another',
        [
            ['fred', 'sync: 2||', ', shape: 3'],
            ['fred', '||fm', 'pw: 5, '],
            ['fred', '|, fm: 4|', ''],
            ['fred', 'sync: 2||', ', fm: 4'],
        ],
        'sync:2,fm:4',
        'sync:2,fm:1,shape:3,pw:5',
    ],
    [
        'past one that they wrote in place of another of theirs',
        [
            ['bob', '||fm', 'pw: 5, '],
            ['fred', '|pw: 5, |', ''],
            ['fred', '||fm', 'pw: 6, '],
            ['fred', '|, fm: 4|', ''],
            ['fred', '||pw', 'fm: 4, '],
        ],
        'sync:2,fm:4',
        'sync:2,fm:1,pw:6',
    ],
])(
    'an entry keeps who changed it when someone moves it %s',
    async (_, edits, bobs, freds) => {
        await edited(
            "x: $saw('c', { sync: 2, fm: 1 })",
            [['bob', 'fm: |1|', '4'], ...edits],
            false,
        );
        const plays = (who: string) => track(sim.preview(who).source);
        expect(plays('bob')).toBe(`x:$saw('c',{${bobs}})`);
        expect(plays('fred')).toBe(`x:$saw('c',{${freds}})`);
    },
);

describe.each([
    ['a module', (option: string) => `$sine('c', { ${option} })`],
    ['an object', (option: string) => `{ ${option} }`],
])('an option in %s that is an option', (_, valueOf) => {
    const [was, is] = [valueOf('fm: 2'), valueOf('fm: 7')];
    const playing = `x: $saw('c', { gate: 1, pw: ${was} })`;
    const change: Edit = ['bob', 'fm: |2|', '7'];
    const out: Edit = ['fred', `|, pw: ${is}|`, ''];

    it.each<[how: string, edits: readonly Edit[], added: string]>([
        [
            'cuts it and pastes it before another',
            [out, ['fred', '||gate', `pw: ${is}, `]],
            '',
        ],
        [
            'writes both in the other order at once',
            [['fred', `|gate: 1, pw: ${is}|`, `pw: ${is}, gate: 1`]],
            '',
        ],
        [
            'moves it once they added one of its name beside it',
            [
                ['fred', 'gate: 1||', ', fm: 3'],
                out,
                ['fred', '||gate', `pw: ${is}, `],
            ],
            ', fm: 3',
        ],
        [
            'moves it once they added one with another in it',
            [
                ['fred', 'gate: 1||', `, shape: ${was}`],
                out,
                ['fred', '||gate', `pw: ${is}, `],
            ],
            `, shape: ${was}`,
        ],
    ])('keeps who changed it when someone %s', async (_how, edits, added) => {
        await edited(playing, [change, ...edits], false);
        const plays = (who: string) => track(sim.preview(who).source);
        expect(plays('bob')).toBe(bare(`x: $saw('c', { pw: ${is}, gate: 1 })`));
        expect(plays('fred')).toBe(
            bare(`x: $saw('c', { pw: ${was}, gate: 1${added} })`),
        );
        expect(sim.preview('fred').needs).toEqual([]);
        await sim.run('fred');
        expect(plays('bob')).toBe(track(sim.docText()));
    });

    it('is not one that someone writes beside it once they took it out', async () => {
        const edits: readonly Edit[] = [
            ['bob', 'sync: 1||', ', fm: 7'],
            ['fred', '|, fm: 7|', ''],
            ['fred', 'gate: 1||', ', fm: 7'],
        ];
        const before = `x: $saw('c', { gate: 1, pw: ${valueOf('sync: 1')} })`;
        await edited(before, edits, false);
        const plays = (who: string) => track(sim.preview(who).source);
        expect(plays('bob')).toBe(bare(before));
        expect(plays('fred')).toBe(track(sim.docText()));
    });
});

/** Values that several edit, and what plays of each's once fred moved them. */
const SHARED: readonly {
    readonly what: string;
    readonly was: string;
    readonly edits: readonly Edit[];
    readonly is: string;
    readonly bob: string;
    readonly cy?: string;
    readonly fred?: string;
}[] = [
    {
        bob: "$sine('c').lpf(7).hpf(8)",
        edits: [
            ['bob', 'lpf(|2|', '7'],
            ['bob', 'hpf(|3|', '8'],
        ],
        is: "$sine('c').lpf(7).hpf(8)",
        was: "$sine('c').lpf(2).hpf(3)",
        what: 'two edits of one performer',
    },
    {
        bob: "$sine('c', { fm: 7, sync: 3 })",
        cy: "$sine('c', { fm: 2, sync: 8 })",
        edits: [
            ['bob', 'fm: |2|', '7'],
            ['cy', 'sync: |3|', '8'],
        ],
        is: "$sine('c', { fm: 7, sync: 8 })",
        was: "$sine('c', { fm: 2, sync: 3 })",
        what: 'an edit each of two others',
    },
    {
        bob: "$sine('c', { fm: 7, sync: 3 })",
        edits: [
            ['bob', 'fm: |2|', '7'],
            ['fred', 'sync: |3|', '8'],
        ],
        fred: "$sine('c', { fm: 2, sync: 8 })",
        is: "$sine('c', { fm: 7, sync: 8 })",
        was: "$sine('c', { fm: 2, sync: 3 })",
        what: 'an edit of theirs and one of whoever moves it',
    },
    {
        bob: "$sine('c', { fm: 2, sync: 8 })",
        cy: "$sine('c', { fm: 2, pw: 9 })",
        edits: [
            ['bob', 'fm: 2||', ', sync: 8'],
            ['cy', 'sync: 8||', ', pw: 9'],
        ],
        is: "$sine('c', { fm: 2, sync: 8, pw: 9 })",
        was: "$sine('c', { fm: 2 })",
        what: 'an option in it from each of two others',
    },
    {
        bob: "$sine('c', { fm: 2, sync: 8 })",
        edits: [
            ['bob', 'fm: 2||', ', sync: 8'],
            ['fred', 'sync: 8||', ', pw: 9'],
        ],
        fred: "$sine('c', { fm: 2, pw: 9 })",
        is: "$sine('c', { fm: 2, sync: 8, pw: 9 })",
        was: "$sine('c', { fm: 2 })",
        what: 'an option in it from them and one from whoever moves it',
    },
    {
        bob: "$sine('c', { fm: 7 })",
        edits: [['bob', "$sine('c'||", ', { fm: 7 }']],
        is: "$sine('c', { fm: 7 })",
        was: "$sine('c')",
        what: 'new options of theirs',
    },
    {
        bob: "$sine('d', { sync: 3 })",
        edits: [
            ['bob', "$sine('|c|", 'd'],
            ['bob', '|fm: 2, |', ''],
        ],
        is: "$sine('d', { sync: 3 })",
        was: "$sine('c', { fm: 2, sync: 3 })",
        what: 'a changed and a deleted argument of theirs',
    },
    {
        bob: "$sine('c', { fm: 2, sync: 8 })",
        edits: [
            ['bob', 'fm: |2|', '7'],
            ['bob', 'sync: |3|', '8'],
            ['fred', 'fm: |7|', '7 + 1'],
        ],
        fred: "$sine('c', { fm: 7 + 1, sync: 3 })",
        is: "$sine('c', { fm: 7 + 1, sync: 8 })",
        was: "$sine('c', { fm: 2, sync: 3 })",
        what: 'an edit of theirs that whoever moves it took over',
    },
    {
        bob: "$sine('c').lpf(7)",
        edits: [
            ['bob', 'lpf(|2|', '7'],
            ['bob', '|.hpf(3)|', ''],
        ],
        is: "$sine('c').lpf(7)",
        was: "$sine('c').lpf(2).hpf(3)",
        what: 'a method that they deleted at its end',
    },
];

describe.each(SHARED)(
    'an option with $what',
    ({ bob, cy, edits, fred, is, was }) => {
        it.each<[how: string, moves: readonly Edit[]]>([
            [
                'cut and pasted',
                [
                    ['fred', `|, pw: ${is}|`, ''],
                    ['fred', '||gate', `pw: ${is}, `],
                ],
            ],
            [
                'moved at once',
                [['fred', `|gate: 1, pw: ${is}|`, `pw: ${is}, gate: 1`]],
            ],
        ])('stays whose each is when it is %s', async (_, moves) => {
            const playing = `x: $saw('c', { gate: 1, pw: ${was} })`;
            await edited(playing, [...edits, ...moves], false);
            const plays = (who: string) => track(sim.preview(who).source);
            const moved = (value = was) =>
                bare(`x: $saw('c', { pw: ${value}, gate: 1 })`);
            expect({
                bob: plays('bob'),
                cy: plays('cy'),
                fred: plays('fred'),
            }).toEqual({ bob: moved(bob), cy: moved(cy), fred: moved(fred) });
            await sim.run('fred');
            await sim.run('cy');
            expect(plays('bob')).toBe(moved(is));
        });
    },
);

it('a new entry keeps who wrote it when whoever moved it types beside it', async () => {
    const edits: readonly Edit[] = [
        ['bob', '{||}', ' fm: 1'],
        ['fred', '{ ||fm', 'sync: 2, '],
        ['fred', 'sync: 2, ||fm', 'gate: 3, '],
        ['bob', 'gate: 3, ||fm', 'pw: 4, '],
        ['fred', '|, fm: 1|}', ''],
        ['fred', 'gate: 3, ||pw', 'fm: 1, '],
        ['bob', '|sync: 2, |', ''],
    ];
    await edited("x: $saw('c', {})", edits, false);
    write('fred', 'gate: 3, ||fm', 'sync: 5, ', true);
    const plays = (who: string) => track(sim.preview(who).source);
    expect(plays('bob')).toBe("x:$saw('c',{fm:1,pw:4})");
    expect(plays('fred')).toBe("x:$saw('c',{gate:3,sync:5})");
});

describe('undoing options that someone else wrote in', () => {
    it('leaves the braces around their entry', async () => {
        await edited("x: $saw('c')", [NEW], false);
        write('fred', 'fm: 1||', ', sync: 2', false);
        sim.peer('bob').undoStep();
        expect(shown()).toBe("x: $saw('c', { sync: 2 })");
        expect(track(sim.preview('fred').source)).toBe(bare(shown()));
        sim.peer('bob').redoStep();
        expect(shown()).toBe("x: $saw('c', { fm: 1, sync: 2 })");
        expect(track(sim.preview('bob').source)).toBe("x:$saw('c',{fm:1})");
    });

    it('leaves an entry whose value they changed', async () => {
        await edited("x: $saw('c')", [NEW], false);
        write('fred', 'fm: |1|', '2', false);
        sim.peer('bob').undoStep();
        expect(shown()).toBe("x: $saw('c', { fm: 2 })");
        expect(track(sim.preview('fred').source)).toBe(bare(shown()));
    });

    it('leaves nothing once they undid theirs', async () => {
        await edited("x: $saw('c')", [NEW], false);
        write('fred', 'fm: 1||', ', sync: 2', false);
        sim.peer('fred').undoStep();
        sim.peer('bob').undoStep();
        expect(shown()).toBe("x: $saw('c')");
        expect(sim.claimOwners()).toEqual({});
    });

    it('gives an entry that was taken out back to whose it was', async () => {
        await edited("x: $saw('c')", [NEW], false);
        write('fred', '{ |fm: 1 |', '', false);
        sim.peer('fred').undoStep();
        expect(new Set(Object.values(sim.claimOwners()))).toEqual(
            new Set(['bob']),
        );
    });

    it('gives it back once whose it was changed the entry beside it', async () => {
        await edited("x: $saw('c')", [NEW], false);
        write('fred', 'fm: 1||', ', sync: 2', false);
        write('fred', '{ |fm: 1, |', '', false);
        write('bob', 'sync: |2|', '3', false);
        sim.peer('fred').undoStep();
        expect(shown()).toBe("x: $saw('c', { fm: 1, sync: 3 })");
        expect(track(sim.preview('bob').source)).toBe(bare(shown()));
    });
});
