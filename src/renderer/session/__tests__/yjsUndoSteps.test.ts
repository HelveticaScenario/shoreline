import { describe, expect, it } from 'vitest';
import { inSession } from './bindingHarness';
import { openTogether } from './undoTogether';

/**
 * What each does in turn. An edit is what it is in, with what goes between two
 * bars, and what it writes there. The user undoes and redoes, and starts a step
 * with every edit that comes after a pause.
 */
type Turn =
    | readonly [who: 'user' | 'peer', place: string, added: string]
    | 'pause'
    | 'undo'
    | 'redo';

/** The text after each undo and redo. */
async function textsOf(source: string, turns: readonly Turn[]) {
    const session = await inSession(source);
    const { binding, hostText, kinds, model, peerEdit, type } = session;
    const steps = 1 + turns.filter((turn) => turn === 'pause').length;
    const texts: string[] = [];
    for (const turn of turns) {
        if (turn === 'pause') {
            binding.stopUndoCapturing('main.sl');
        } else if (turn === 'undo' || turn === 'redo') {
            const sent = kinds.length;
            binding[turn]('main.sl');
            texts.push(model.getValue());
            expect(hostText()).toBe(model.getValue());
            // One message for each step at most.
            expect(kinds.length - sent).toBeLessThanOrEqual(steps);
        } else {
            const [who, place, added] = turn;
            const [before, gone, after] = place.split('|');
            const found = model.getValue().indexOf(before + gone + after);
            expect(found, place).not.toBe(-1);
            const at = found + before.length;
            if (who === 'user') {
                type(at, added, gone.length);
            } else {
                peerEdit((text) => {
                    text.insert(at + gone.length, added);
                    text.delete(at, gone.length);
                });
            }
        }
    }
    return texts;
}

const SAW = "x: $saw('c')";
const OPTIONS: Turn = ['user', "'c'||)", ', { fm: 1 }'];
const SYNC: Turn = ['peer', 'fm: 1||', ', sync: 2'];

describe('undoing code that a peer wrote in', () => {
    it('leaves the braces and commas of their entry, as one step', async () => {
        const left = "x: $saw('c', { sync: 2 })";
        expect(
            await textsOf(SAW, [OPTIONS, SYNC, 'undo', 'redo', 'undo']),
        ).toEqual([left, "x: $saw('c', { fm: 1, sync: 2 })", left]);
    });

    it('leaves them also where the step took out code', async () => {
        const turns: Turn[] = [['user', '|2|', '3'], OPTIONS, SYNC];
        const source = "x: $saw('c')\ny: $sine(2)";
        expect(await textsOf(source, [...turns, 'undo'])).toEqual([
            "x: $saw('c', { sync: 2 })\ny: $sine(2)",
        ]);
    });

    it('leaves a module that they changed, with what is in it', async () => {
        const turns: Turn[] = [
            ['user', "'c')||", '.lpf(100)'],
            ['peer', 'lpf(|1|', '2'],
            'undo',
        ];
        expect(await textsOf(SAW, turns)).toEqual(["x: $saw('c').lpf(200)"]);
    });

    it('leaves it also once an undo left the options in it', async () => {
        const left = "x: $saw('c', { sync: 0, fm: $sine(2, { pw: 3 }) })";
        const turns: Turn[] = [
            ['user', 'sync: 0||', ', fm: $sine(2)'],
            'pause',
            ['user', '$sine(2||', ', { phase: 1 }'],
            ['peer', 'phase: 1||', ', pw: 3'],
            'undo',
            'undo',
        ];
        const source = "x: $saw('c', { sync: 0 })";
        expect(await textsOf(source, turns)).toEqual([left, left]);
    });

    it('takes it all out where they wrote elsewhere', async () => {
        const turns: Turn[] = [OPTIONS, ['peer', "'c||", '2'], 'undo'];
        expect(await textsOf(SAW, turns)).toEqual(["x: $saw('c2')"]);
    });

    it('puts back what it replaced before what they put after it', async () => {
        const turns: Turn[] = [
            ['user', "|$saw('c')|", '$noise()'],
            ['peer', '$noise()||', '.amp(2)'],
            'undo',
        ];
        expect(await textsOf(SAW, turns)).toEqual(["x: $saw('c').amp(2)"]);
    });
});

describe('undoing once there is nothing left of a step', () => {
    it.each<[string, string, Turn[]]>([
        [
            'as they took it out',
            "x: $saw('c', { sync: 2 })",
            [
                ['user', 'fm: 1||', ', pw: 2'],
                ['peer', 'fm: 1|, pw: 2|', ', sync: 2'],
            ],
        ],
        [
            'as they made it theirs',
            "x: $saw('c', { pw: 25 })",
            [
                ['user', 'fm: 1||', ', pw: 2'],
                ['peer', 'pw: 2||', '5'],
            ],
        ],
    ])('goes on to the step before it, %s', async (_, left, turns) => {
        expect(
            await textsOf(SAW, [OPTIONS, 'pause', ...turns, 'undo']),
        ).toEqual([left]);
    });
});

describe('undoing code that an undo brought back', () => {
    it.each<[string, Turn, string]>([
        ['of the options', ['user', "'c'|, { fm: 1, sync: 2 }|", ''], ''],
        ['of their entry', ['user', 'fm: 1|, sync: 2|', ''], ''],
    ])('knows theirs after a deletion %s', async (_, deletion) => {
        const turns: Turn[] = [
            OPTIONS,
            'pause',
            SYNC,
            deletion,
            'undo',
            'undo',
        ];
        expect(await textsOf(SAW, turns)).toEqual([
            "x: $saw('c', { fm: 1, sync: 2 })",
            "x: $saw('c', { sync: 2 })",
        ]);
    });

    it('takes out just that code, and all of it', async () => {
        const turns: Turn[] = [
            ['user', '[1]||', ', { fm: 1, pw: 4 }'],
            'pause',
            ['user', 'fm: 1|, pw: 4|', ''],
            ['peer', '{ |fm: 1| }', ''],
            'undo',
            'undo',
        ];
        expect(await textsOf('x: $mix([1])', turns)).toEqual([
            'x: $mix([1], { pw: 4 })',
            'x: $mix([1])',
        ]);
    });
});

describe('undoing a deletion where a peer deleted more since', () => {
    it('puts one comma between the entries there are', async () => {
        const source = "x: $saw('c', { fm: 1, sync: 2, pw: 3 })";
        const turns: Turn[] = [
            ['user', '|sync: 2, |', ''],
            ['peer', '|fm: 1, |', ''],
            'undo',
        ];
        expect(await textsOf(source, turns)).toEqual([
            "x: $saw('c', { sync: 2, pw: 3 })",
        ]);
    });

    it('puts nothing back of a line that they deleted', async () => {
        const turns: Turn[] = [
            ['user', "'|c|'", 'd'],
            ['peer', "|x: $saw('d')\n|", ''],
            'undo',
        ];
        expect(await textsOf(`${SAW}\ny: $noise()`, turns)).toEqual([
            'y: $noise()',
        ]);
    });
});

describe('undoing where a peer wrote only elsewhere', () => {
    it.each([
        ['x: $adsr({ attack: 10, decay: 5 })', '1|0, |decay', '5, '],
        ["x: $saw('c', 100, 200)", '10|0, |200', ''],
        ['const f = (a: string, b: number) => a', 'string|, b: number|', ''],
        ["x: $saw('c', { fm: 1 })", '|fm: |1', 'sync: '],
        ["x: $saw('c', { fm: on ? 1 : 2 })", 'on ? |1 : 2|', '3 : 4'],
        ['const [, b] = pair', '[||,', 'a'],
        [
            "case 1: return 'c'\n  default: return 'd'",
            "\n|  default: return 'd'|",
            '',
        ],
    ])('gives back %s', async (source, place, added) => {
        const texts = await textsOf(source, [
            ['user', place, added],
            ['peer', '||', '// hi\n'],
            'undo',
            'redo',
            'undo',
        ]);
        const before = `// hi\n${source}`;
        expect(texts).toEqual([
            before,
            expect.not.stringMatching(before),
            before,
        ]);
    });
});

describe('undoing and redoing several steps', () => {
    const change = (from: number, to: number): Turn => [
        'user',
        `fm: |${from}|`,
        `${to}`,
    ];
    const SOURCE = "x: $saw('c', { fm: 0 })";
    const withFm = (value: number) => `x: $saw('c', { fm: ${value} })`;

    it('gives back each value in turn', async () => {
        const turns: Turn[] = [change(0, 1), 'pause', change(1, 2)];
        expect(
            await textsOf(SOURCE, [...turns, 'undo', 'undo', 'redo', 'redo']),
        ).toEqual([1, 0, 1, 2].map(withFm));
    });

    it('goes past a step that left the text as it was', async () => {
        const turns: Turn[] = [
            change(0, 5),
            'pause',
            change(5, 6),
            change(6, 5),
        ];
        expect(
            await textsOf(SOURCE, [...turns, 'undo', 'redo', 'undo']),
        ).toEqual([0, 5, 0].map(withFm));
    });

    it('redoes what an undo with nothing left to undo came after', async () => {
        const turns: Turn[] = [
            change(0, 1),
            'pause',
            ['peer', 'fm: |1|', '2'],
            change(2, 3),
        ];
        expect(
            await textsOf(SOURCE, [...turns, 'undo', 'undo', 'redo']),
        ).toEqual([2, 2, 3].map(withFm));
    });
});

describe('undoing many steps in a long patch', () => {
    const tracks = Array.from(
        { length: 300 },
        (_, i) =>
            `t${i}: $saw($p('c${i % 7} e2'), { fm: $sine(${i}), sync: 2 })\n` +
            `    .lpf($sine(${i}).range(200, 4000), { res: 1 })\n`,
    );

    it('takes no longer than a moment', () => {
        const { put, take, text } = openTogether(tracks.join(''));
        const start = text.toJSON().indexOf('t150:');
        const end = start + tracks[150].length;
        for (let i = 0; i < 60; i++) {
            const added = `    .hpf(${i})\n`;
            put({ added, end, start: end }, { isApart: true, isUser: true });
        }
        const last = text.toJSON().indexOf('t151:');
        put({ added: '', end: last, start }, { isApart: true, isUser: false });
        const left = tracks.toSpliced(150, 1).join('');
        expect(take('undo')).toBe(left);
    }, 5000);

    it('takes no longer once a peer has replaced all of it', () => {
        const patch = tracks.slice(0, 100).join('');
        const { put, take, text } = openTogether(patch);
        for (let i = 0; i < 60; i++) {
            const start = text.toJSON().indexOf('sync: 2', i * 100);
            const added = `sync: ${i + 3}`;
            put(
                { added, end: start + 7, start },
                { isApart: true, isUser: true },
            );
        }
        const added = "b: $tri('d2')\n";
        const end = text.toJSON().length;
        put({ added, end, start: 0 }, { isApart: true, isUser: false });
        expect(take('undo')).toBe(added);
    }, 5000);
});

describe('undoing one edit of many lines', () => {
    it('gives each line back, and the edit again on redo', async () => {
        const lines = Array.from(
            { length: 400 },
            (_, i) => `t${i}: $saw('c${i % 5}', { fm: ${i}, sync: 2 })`,
        );
        const source = lines.join('\n');
        const written = lines
            .filter((_, i) => i % 7 !== 0)
            .map((line) => line.replace('$saw', '$sine').replace(' 2 ', ' 3 '))
            .join('\n');
        const { binding, hostText, model, type } = await inSession(source);
        type(0, written, source.length);
        binding.undo('main.sl');
        expect(model.getValue()).toBe(source);
        expect(hostText()).toBe(source);
        binding.redo('main.sl');
        expect(model.getValue()).toBe(written);
        expect(hostText()).toBe(written);
    });
});
