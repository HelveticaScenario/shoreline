/**
 * Moving a line past one that someone else changed or added is no edit of that
 * one, though the editor writes it anew on the other side of what moves.
 */

import { describe, expect, it } from 'vitest';
import { ANN, BOB, CY, moveSession as session, PATH } from './moveSession';

const [A, B, D] = ["a: $saw('c2')", "b: $sine('e4')", 'd: $noise()'];
const TRACKS = `${A}\n${B}\n${D}\n`;
const [LPF, AMP, HPF] = ['    .lpf(3)', '    .amp(4)', '    .hpf(5)'];
const CHAIN = `${A}\n${LPF}\n${AMP}\n${HPF}\n${D}\n`;
const LIST =
    "a: $mix([\n    $saw('c2'),\n    $sine('e4'),\n    $noise(),\n])\n";

describe('moving a line past one that someone changed', () => {
    it.each([
        ['a track down', TRACKS, A, 1, 'e4', [B, A, D]],
        ['a track up', TRACKS, D, -1, 'e4', [A, D, B]],
        ['a module down', CHAIN, LPF, 1, '4', [A, AMP, LPF, HPF, D]],
        ['a module up', CHAIN, HPF, -1, '4', [A, LPF, HPF, AMP, D]],
        ['two modules', CHAIN, `${LPF}\n${AMP}`, 1, '5', [A, HPF, LPF, AMP, D]],
    ] as const)(
        'leaves the change with them: %s',
        async (_, playing, lines, by, was, now) => {
            for (const who of [ANN, BOB]) {
                const { change, move, run } = await session(playing);
                change(was, '7');
                move(lines, by);
                expect(await run(who)).toBe(
                    who === ANN
                        ? playing.replace(was, '7')
                        : `${now.join('\n')}\n`,
                );
            }
        },
    );

    it('leaves the change with them once it is undone', async () => {
        const { change, move, run } = await session(TRACKS);
        change('e4', 'g4');
        move(A, 1);
        move(A, -1, BOB, 'undo');
        expect(await run(BOB)).toBe(TRACKS);
        expect(await run(ANN)).toBe(TRACKS.replace('e4', 'g4'));
    });
});

describe('moving a line past one that someone changed at its end', () => {
    it.each([
        [
            'deleted the last method of',
            TRACKS.replace("'e4')", "'e4').pan(1)"),
            '.pan(1)',
            '',
        ],
        ['left out a bracket of', TRACKS, "'e4')", "'e4'"],
        [
            'took the comment mark out of',
            TRACKS.replace(B, `// ${B}`),
            '// ',
            '',
        ],
    ])(
        'leaves the change with whoever %s it',
        async (_, playing, was, written) => {
            const past = playing.split('\n')[1];
            for (const [lines, by, now] of [
                [A, 1, [past, A, D]],
                [D, -1, [A, D, past]],
            ] as const) {
                const { change, move, owners, run } = await session(playing);
                change(was, written);
                move(lines, by);
                expect(await run(BOB)).toBe(`${now.join('\n')}\n`);
                expect(owners(PATH)).toEqual([ANN]);
            }
        },
    );

    it('asks nobody where they commented the line out', async () => {
        for (const who of [ANN, BOB]) {
            const { change, move, run } = await session(CHAIN);
            change('.amp', '// .amp');
            move(LPF, 1);
            expect(await run(who)).toBe(
                who === ANN
                    ? CHAIN.replace('.amp', '// .amp')
                    : `${[A, AMP, LPF, HPF, D].join('\n')}\n`,
            );
        }
    });
});

it.each([
    ['down', 1, [A, D, B]],
    ['up', -1, [B, A, D]],
] as const)(
    'moving a line that someone commented out leaves that with them: %s',
    async (_, by, now) => {
        for (const who of [ANN, BOB]) {
            const { change, move, run } = await session(TRACKS);
            change('b:', '// b:');
            move(`// ${B}`, by);
            expect(await run(who)).toBe(
                who === ANN
                    ? TRACKS.replace(B, `// ${B}`)
                    : `${now.join('\n')}\n`,
            );
        }
    },
);

describe('moving a line back that someone else moved', () => {
    it.each([
        ['a track', TRACKS],
        ['a track of two lines', TRACKS.replace(B, `${B}\n    .amp(2)`)],
    ])('leaves nothing of %s to play', async (_, playing) => {
        const { move, run } = await session(playing);
        const lines = playing.split('\n').slice(1, -2);
        lines.forEach(() => move(D, -1, CY));
        lines.forEach(() => move(D, 1, ANN));
        expect(await run(ANN)).toBe(playing);
        expect(await run(CY)).toBe(playing);
    });
});

describe('moving a line past one that someone added', () => {
    const NEW = "t: $pulse('a1')";

    it.each([
        ['a track down', TRACKS, B, 1, B, `\n${NEW}`],
        ['a track down, from the top', TRACKS, A, 1, A, `\n${NEW}`],
        ['a track up', TRACKS, B, -1, A, `\n${NEW}`],
        ['a module down', CHAIN, LPF, 1, LPF, '\n    .pan(1)'],
        ['a module up', CHAIN, AMP, -1, LPF, '\n    .pan(1)'],
        ['an entry', LIST, "    $sine('e4'),", -1, "'c2'),", '\n    $x(),'],
    ] as const)(
        'leaves it with them: %s',
        async (_, playing, lines, by, after, code) => {
            for (const who of [ANN, BOB]) {
                const { add, move, run } = await session(playing);
                add(after, code);
                move(lines, by);
                const theirs = playing.replace(after, () => after + code);
                expect(await run(who)).toBe(who === ANN ? theirs : playing);
            }
        },
    );

    it.each([1, -1] as const)(
        'leaves all lines of it with them, by %i',
        async (by) => {
            const code = `\n${NEW}\n    .amp(3)`;
            for (const who of [ANN, BOB]) {
                const { add, move, run } = await session(TRACKS);
                add(A, code);
                move(by === 1 ? A : B, by);
                move(by === 1 ? A : B, by);
                const theirs = TRACKS.replace(A, () => A + code);
                expect(await run(who)).toBe(who === ANN ? theirs : TRACKS);
            }
        },
    );

    it('leaves the track moved where someone else deletes the one above', async () => {
        for (const [who, now] of [
            [ANN, [A, NEW, B, D]],
            [BOB, [A, B, D]],
            [CY, [B, D]],
        ] as const) {
            const { add, change, move, run } = await session(TRACKS);
            add(A, `\n${NEW}`);
            move(B, -1);
            change(`${A}\n`, '', CY);
            expect(await run(who)).toBe(`${now.join('\n')}\n`);
        }
    });
});

describe('a track deleted below one that someone broke', () => {
    it('is one edit of whoever deletes it, also once it was put back', async () => {
        const last = `\n${D}`;
        const { change, run } = await session(`${A}\n${B}${last}`);
        change("'e4')", '');
        change(last, '');
        change('$sine(', `$sine(${last}`);
        change(last, '', BOB);
        expect(await run(BOB)).toBe(`${A}\n${B}`);
        await expect(run(ANN)).rejects.toThrow('not finished');
    });

    it('is one edit where both were deleted at once', async () => {
        const last = `\n${D}`;
        const { change, run } = await session(`${A}\n${B}${last}`);
        change(`'e4')${last}`, '');
        change('$sine(', `$sine(${last}`);
        change(last, '', BOB);
        expect(await run(BOB)).toBe(`${A}\n${B}`);
    });
});
