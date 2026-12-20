import { afterAll, describe, expect, test, vi } from 'vitest';
import { Conductor } from '../conductor';
import type { SongToMainMessage } from '../protocol';
import { closeCompiler, conduct } from './conductorHarness';

afterAll(closeCompiler);

const LINEAR = `
export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue('groove', { bars: 4 });
    await cue({ bass: 'drop' }, { bars: 2 });
}
`;

describe('the conductor', () => {
    test('names each cue two bars before the one before it ends', () => {
        const { clock, cues, sent } = conduct(LINEAR);
        expect(cues()).toEqual([['intro', 0, 8, 3]]);
        clock(5.99);
        expect(cues()).toHaveLength(1);
        clock(6);
        expect(cues()).toEqual([
            ['intro', 0, 8, 3],
            ['groove', 8, 4, 4],
        ]);
        clock(10);
        expect(cues().at(-1)).toEqual([{ bass: 'drop' }, 12, 2, 5]);
        expect(sent.some((msg) => msg.type === 'ended')).toBe(false);
        clock(12);
        expect(sent.at(-1)).toEqual({ runId: 1, type: 'ended' });
    });

    test('a run started far ahead emits what a live run emits', () => {
        const script = `
export async function arrange() {
    await cue('a', { bars: 4 });
    await loopUntil(() => bar() >= 20, async () => {
        await cue('b', { bars: 2 });
        await cue('c', { bars: 1.5 });
    });
    await cue('d', { bars: 3 });
}
`;
        const live = conduct(script);
        for (let at = 0; at <= 40; at += 0.25) {
            live.clock(at);
        }
        const fast = conduct(script, 40);
        expect(fast.cues()).toEqual(live.cues());
        expect(fast.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['a', 0],
            ['b', 4],
            ['c', 6],
            ['b', 7.5],
            ['c', 9.5],
            ['b', 11],
            ['c', 13],
            ['b', 14.5],
            ['c', 16.5],
            ['b', 18],
            ['c', 20],
            ['d', 21.5],
        ]);
        expect(fast.sent.slice(-2).map(({ type }) => type)).toEqual([
            'ended',
            'started',
        ]);
    });

    test('an abort rejects the awaits and the run sends nothing more', () => {
        const script = `
export async function arrange() {
    try {
        await cue('a', { bars: 4 });
    } catch {
        await cue('caught', { bars: 1 });
    }
}
`;
        const { clock, conductor, sent } = conduct(script);
        conductor.handle({ runId: 1, type: 'abort' });
        const before = sent.length;
        clock(100);
        expect(sent).toHaveLength(before);
    });

    test('scope at the top level is sent, inside arrange it is an error', () => {
        const top = conduct(
            "scope('bass', 'pad');\nexport async function arrange() {}\n",
        );
        expect(top.sent[0]).toEqual({
            runId: 1,
            slots: ['bass', 'pad'],
            type: 'scope',
        });
        const inner = conduct(
            "export async function arrange() {\n    scope('bass');\n}\n",
        );
        expect(inner.sent).toEqual([
            {
                line: 2,
                message: 'scope() belongs at the top level of the script',
                runId: 1,
                type: 'error',
            },
        ]);
    });

    test('a pass of loopUntil that cues nothing is an error at its line', () => {
        const { sent } = conduct(
            'export async function arrange() {\n    await loopUntil(() => false, async () => {});\n}\n',
        );
        expect(sent).toEqual([
            expect.objectContaining({
                message: expect.stringContaining('cued nothing'),
                type: 'error',
            }),
        ]);
    });

    test('queue launches from where the script stands, and the arrangement goes on', () => {
        const { clock, cues, sent } = conduct(`
export async function arrange() {
    await cue('a', { bars: 4 });
    queue('break', { on: 'nextBeat' });
    queue({ bass: 'fill' }, { bars: 0.5, on: 'nextBar' });
    await cue('b', { bars: 4 });
}
`);
        clock(2);
        expect(sent.filter(({ type }) => type === 'launch')).toEqual([
            {
                from: 4,
                line: 4,
                on: 'nextBeat',
                ref: 'break',
                runId: 1,
                type: 'launch',
            },
            {
                bars: 0.5,
                from: 4,
                line: 5,
                on: 'nextBar',
                ref: { bass: 'fill' },
                runId: 1,
                type: 'launch',
            },
        ]);
        expect(cues()).toEqual([
            ['a', 0, 4, 3],
            ['b', 4, 4, 6],
        ]);
    });

    test('queue takes bars in whole beats, above 0', () => {
        for (const bars of ['0', '-1', '0.3', 'Infinity', "'2'"]) {
            const { sent } = conduct(
                `export async function arrange() {\n    queue('a', { bars: ${bars}, on: 'nextBar' });\n}\n`,
            );
            expect(sent).toEqual([
                expect.objectContaining({
                    line: 2,
                    message: expect.stringMatching(
                        /^queue\(\) takes \{ bars \}/,
                    ),
                    type: 'error',
                }),
            ]);
        }
    });

    test('the run outlives arrange(): what it left running still launches', () => {
        const { clock, sent } = conduct(`
export async function arrange() {
    cue('a', { bars: 4 }).then(() => queue('b', { on: 'nextBar' }));
}
`);
        expect(sent.map(({ type }) => type)).toEqual([
            'cue',
            'ended',
            'started',
        ]);
        clock(2);
        expect(sent.at(-1)).toMatchObject({
            from: 4,
            ref: 'b',
            type: 'launch',
        });
    });

    test('loopUntil decides each pass a bar before it would begin, read a quarter bar later', () => {
        const { clock, cues } = conduct(`
export async function arrange() {
    await loopUntil(
        () => bar() >= 8,
        async () => {
            await cue('a', { bars: 4 });
        },
    );
    await cue('b', { bars: 4 });
}
`);
        expect(cues().map(([ref, at]) => [ref, at])).toEqual([['a', 0]]);
        clock(3.24);
        expect(cues()).toHaveLength(1);
        clock(3.25);
        expect(cues().map(([ref, at]) => [ref, at])).toEqual([
            ['a', 0],
            ['a', 4],
        ]);
        clock(7.24);
        expect(cues()).toHaveLength(2);
        clock(7.25);
        expect(cues().at(-1)?.slice(0, 2)).toEqual(['b', 8]);
    });

    test('a runaway pass times out as an error, after a cue too', () => {
        const first = conduct(
            'export async function arrange() {\n    while (true) {}\n}\n',
        );
        expect(first.sent).toEqual([
            expect.objectContaining({
                message:
                    'The song ran for over 100 ms without awaiting a cue or returning from a MIDI handler.',
                type: 'error',
            }),
        ]);
        const later = conduct(`
export async function arrange() {
    await cue('a', { bars: 4 });
    for (;;) {}
}
`);
        later.clock(2);
        expect(later.sent.at(-1)).toMatchObject({ type: 'error' });
    });

    test('a script without arrange, or with bad arguments, is an error', () => {
        expect(conduct('export const x = 1;\n').sent).toEqual([
            expect.objectContaining({
                message: 'A song script exports async function arrange()',
                type: 'error',
            }),
        ]);
        expect(
            conduct(
                "export async function arrange() {\n    await cue('a', { bars: 0 });\n}\n",
            ).sent,
        ).toEqual([
            expect.objectContaining({
                line: 2,
                message: 'cue() takes { bars }, a number above 0',
            }),
        ]);
    });

    test('no timers, require or process in the script', () => {
        const { sent } = conduct(
            'export async function arrange() {\n    await cue(typeof setTimeout + typeof require + typeof process, { bars: 1 });\n}\n',
        );
        expect(sent[0]).toMatchObject({ ref: 'undefinedundefinedundefined' });
    });

    test('says a run started once it caught up, and not when it failed', () => {
        const ok = conduct(LINEAR, 9);
        expect(ok.sent.at(-1)).toEqual({ runId: 1, type: 'started' });
        expect(ok.cues()).toHaveLength(2);
        const thrown = conduct(
            "export async function arrange() {\n    await cue('a', { bars: 4 });\n    throw new Error('half typed');\n}\n",
            9,
        );
        expect(thrown.sent.map(({ type }) => type)).toEqual(['cue', 'error']);
    });

    test('takes cue lengths in whole beats only', () => {
        expect(
            conduct(
                "export async function arrange() {\n    await cue('a', { bars: 0.3 });\n}\n",
            ).sent,
        ).toEqual([
            expect.objectContaining({
                line: 2,
                message:
                    'cue() takes { bars } in whole beats: a multiple of 1/4 in 4 beats to the bar',
                type: 'error',
            }),
        ]);
        expect(
            conduct(
                "export async function arrange() {\n    await cue('a', { bars: 0.75 });\n}\n",
            ).cues(),
        ).toEqual([['a', 0, 0.75, 2]]);
    });

    test('an abort leaves no rejection unhandled, of a cue the script never awaited', async () => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
            const { conductor } = conduct(`
export async function arrange() {
    cue('intro', { bars: 8 });
    await cue('verse', { bars: 8 });
}
`);
            conductor.handle({ runId: 1, type: 'abort' });
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(unhandled).not.toHaveBeenCalled();
        } finally {
            process.off('unhandledRejection', unhandled);
        }
    });

    test('answers pings', () => {
        const sent: SongToMainMessage[] = [];
        new Conductor((msg) => sent.push(msg)).handle({ id: 7, type: 'ping' });
        expect(sent).toEqual([{ id: 7, type: 'pong' }]);
    });
});
