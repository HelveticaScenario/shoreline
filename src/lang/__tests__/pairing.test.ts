import { describe, expect, it } from 'vitest';
import { pairSlots, readPatchTree, surePairOf } from '../index';

const text = (lines: readonly string[]) => lines.join('\n');

/** The statements of `from` and `to` that are the same one, by their code. */
function pairsOf(
    from: readonly string[],
    to: readonly string[],
): [string, string][] {
    const [was, now] = [from, to].map((each) => readPatchTree(text(each)));
    const pairs = pairSlots(was.slots, now.slots);
    return was.slots.flatMap((slot): [string, string][] => {
        const pair = pairs.get(slot);
        if (pair) {
            expect(pairs.get(pair)).toBe(slot);
        }
        return pair ? [[slot.sourceText, pair.sourceText]] : [];
    });
}

const same = (...lines: string[]) => lines.map((line) => [line, line]);

describe('statements of two texts', () => {
    const [A, B, C] = ['log(1)', 'log(2)', 'log(3)'].map((l) => `console.${l}`);
    const BASS = "bass: $saw('c2')";

    it('are the same one by their name, wherever it is', () => {
        const edited = "bass: $sine('e4').lpf(800)";
        expect(pairsOf([BASS, 'const x = 1'], ['const x = 2', edited])).toEqual(
            [
                [BASS, edited],
                ['const x = 1', 'const x = 2'],
            ],
        );
        expect(pairsOf([BASS], ["pad: $saw('c2')"])).toEqual([]);
    });

    it.each([
        ['typed above', [A, B], [C, A, B], same(A, B)],
        ['typed between', [A, B], [A, C, B], same(A, B)],
        ['deleted above', [A, B], [B], same(B)],
        [
            'edited',
            [A, B],
            [A, C],
            [
                [A, A],
                [B, C],
            ],
        ],
        [
            'edited, all of them',
            [A, B],
            [C, 'console.log(4)'],
            [
                [A, C],
                [B, 'console.log(4)'],
            ],
        ],
        [
            'a copy below another statement',
            [A, BASS],
            [A, BASS, A],
            same(A, BASS),
        ],
        [
            'a copy above another statement',
            [BASS, A],
            [A, BASS, A],
            same(BASS, A),
        ],
    ] as [string, string[], string[], [string, string][]][])(
        'that repeat keep theirs when one is %s',
        (_what, from, to, pairs) => {
            expect(pairsOf(from, to)).toEqual(pairs);
        },
    );

    it('are the same one below code half typed, whose ID they may share', () => {
        const [kick, chain] = ['kick: $saw(1)', '$saw(2).scope()'];
        const found = expect.arrayContaining([[chain, chain]]);
        for (const typed of ['[', '- level (', '$saw(']) {
            expect(pairsOf([kick, chain], [kick, typed, chain])).toEqual(found);
        }
    });

    it('that repeat are told apart by those around them', () => {
        expect(pairsOf([A, BASS, B], [A, C, BASS, 'console.log(4)'])).toEqual([
            [A, A],
            [BASS, BASS],
            [B, 'console.log(4)'],
        ]);
        // One is gone and another is new, not one that moved past B.
        expect(pairsOf([A, B, BASS], [B, C, BASS])).toEqual(same(B, BASS));
    });

    it('that repeat are the same in any layout', () => {
        const [low, high] = ['c1', 'e1'].map((note) => `$saw("${note}").out()`);
        const laidOut = [low, high].map((line) =>
            line.replaceAll('"', "'").replace('.out', '\n    .out'),
        );
        const swapped = [
            [low, laidOut[0]],
            [high, laidOut[1]],
        ];
        expect(pairsOf([low, high], laidOut.toReversed())).toEqual(
            pairsOf([low, high], [high, low]).map(([was, now]) => [
                was,
                swapped.find(([line]) => line === now)![1],
            ]),
        );
        expect(pairsOf([low, high], [laidOut[1]])).toEqual([
            [high, laidOut[1]],
        ]);
    });

    it('that repeat are told apart by their code when one is added beside an edit', () => {
        const [out, edited] = [500, 700].map(
            (freq) => `$out($saw('c2').lpf(${freq}))`,
        );
        expect(pairsOf([out], ["$out($sine('e4'))", edited])).toEqual([
            [out, edited],
        ]);
    });
});

describe('the item another surely is', () => {
    const items = (code: string) =>
        code.split(' ').map((sourceText) => ({ sourceText }));

    it.each([
        ['a b', 'a b', 1, 'b'],
        ['a b', 'c a b', 2, 'b'],
        ['f(1,x) f(2,y)', 'f(1,x) f(3,y)', 1, 'f(2,y)'],
        ['f(1,x) f(2,y)', 'f(4,x) f(3,y)', 1, 'f(2,y)'],
        ['f("1",x) f("2",y)', "f('2',y,)", 0, 'f("2",y)'],
        // It is new.
        ['a b', 'c a b', 0, undefined],
        // Both changed places.
        ['f(1,x) f(2,y)', 'f(3,y) f(1,x)', 0, undefined],
        // Either copy may be the new one.
        ['a', 'a a', 0, undefined],
        // Either may be the one that is gone.
        ['f(1) f(2)', 'f(3)', 0, undefined],
    ])('of %j in %j, for number %i', (from, to, nth, expected) => {
        const now = items(to);
        expect(surePairOf(items(from), now, now[nth])?.sourceText).toBe(
            expected,
        );
    });
});
