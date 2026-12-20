import { afterAll, describe, expect, test } from 'vitest';
import { SEEK_MAX_CUES } from '../protocol';
import { seekLine } from '../songSeek';
import { closeCompiler, conduct, midiEvent } from './conductorHarness';

afterAll(closeCompiler);

const LINEAR = `
export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue('groove', { bars: 4 });
    await cue({ bass: 'drop' }, { bars: 2 });
}
`;

const LOOPS = `
export async function arrange() {
    await cue('a', { bars: 4 });
    await loopUntil(() => bar() >= 20, async () => {
        await cue('b', { bars: 2 });
        await cue('c', { bars: 1.5 });
    });
    await cue('d', { bars: 3 });
}
`;

const errors = (run: ReturnType<typeof conduct>) =>
    run.ofType('error').map(({ message }) => message);

describe('a seek', () => {
    test('plays the script from its start to the first cue on its line, and stands there', () => {
        const run = conduct(LINEAR, -0.5, 100, [], 5);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['intro', 0],
            ['groove', 8],
            [{ bass: 'drop' }, 12],
        ]);
        expect(run.sent.at(-1)).toEqual({ at: 12, runId: 1, type: 'started' });
        expect(run.ofType('ended')).toEqual([]);
        run.clock(12);
        expect(run.ofType('ended')).toHaveLength(1);
    });

    test('lands on the cue a live run reaches through a loop, at the same bar', () => {
        const live = conduct(LOOPS);
        for (let at = 0; at <= 30; at += 0.25) {
            live.clock(at);
        }
        const d = live.cues().find(([ref]) => ref === 'd')!;
        const seek = conduct(LOOPS, -0.5, 100, [], 8);
        expect(seek.sent.at(-1)).toEqual({
            at: d[1],
            runId: 1,
            type: 'started',
        });
        expect(seek.cues()).toEqual(live.cues());
    });

    test('lands on the first pass of a loop when its line is inside it', () => {
        const seek = conduct(LOOPS, -0.5, 100, [], 6);
        expect(seek.sent.at(-1)).toEqual({ at: 6, runId: 1, type: 'started' });
    });

    test('plays a loop over a note once, and the loops after the landing listen as a live run does', () => {
        const script = `
const pad = midi.note(36);
export async function arrange() {
    await cue('a', { bars: 4 });
    await loopUntil(pad, async () => {
        await cue('b', { bars: 2 });
    });
    await cue('c', { bars: 4 });
    await loopUntil(pad, async () => {
        await cue('d', { bars: 2 });
    });
    await cue('e', { bars: 4 });
}
`;
        const run = conduct(script, -0.5, 100, [], 8);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['a', 0],
            ['b', 4],
            ['c', 6],
        ]);
        expect(run.sent.at(-1)).toMatchObject({ at: 6, type: 'started' });
        run.clock(12);
        expect(
            run
                .cues()
                .map(([ref]) => ref)
                .slice(3),
        ).toEqual(['d', 'd']);
        run.midi(midiEvent('press', 36), 12.5);
        run.clock(15);
        expect(
            run
                .cues()
                .map(([ref, at]) => [ref, at])
                .slice(3),
        ).toEqual([
            ['d', 10],
            ['d', 12],
            ['e', 14],
        ]);
    });

    test('lands on a launch arrange() queues on its line', () => {
        const run = conduct(
            `
export async function arrange() {
    await cue('a', { bars: 4 });
    queue('fill', { on: 'nextBar', bars: 1 });
    await cue('b', { bars: 4 });
}
`,
            -0.5,
            100,
            [],
            4,
        );
        expect(run.sent.at(-1)).toEqual({ at: 4, runId: 1, type: 'started' });
        expect(run.cues().map(([ref]) => ref)).toEqual(['a', 'b']);
    });

    test('is replayed by a reload as it went: each note loop before the landing ends after one pass, later ones listen', () => {
        const script = `
const pad = midi.note(36);
export async function arrange() {
    await loopUntil(pad, async () => {
        await cue('a', { bars: 4 });
    });
    await cue('b', { bars: 16 });
    await loopUntil(pad, async () => {
        await cue('c', { bars: 2 });
    });
}
`;
        const seek = conduct(script, -0.5, 100, [], 7);
        expect(seek.sent.at(-1)).toMatchObject({ at: 4, type: 'started' });
        const press = { event: midiEvent('press', 36), position: 22, song: 20 };
        seek.midi(press.event, press.position, press.song);
        for (let at = 4; at <= 30; at += 0.25) {
            seek.clock(at);
        }
        const replay = conduct(script, 30, 100, [press], undefined, 4);
        expect(replay.cues()).toEqual(seek.cues());
        expect(replay.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['a', 0],
            ['b', 4],
            ['c', 20],
            ['c', 22],
        ]);
        expect(
            conduct(script, 30)
                .cues()
                .map(([ref]) => ref),
        ).toEqual(Array.from({ length: 8 }, () => 'a'));
    });

    test('names its launches as replayed', () => {
        const run = conduct(
            `
export async function arrange() {
    await cue('a', { bars: 4 });
    queue('fill', { on: 'nextBar', bars: 1 });
    await cue('b', { bars: 4 });
}
`,
            -0.5,
            100,
            [],
            5,
        );
        expect(run.ofType('launch')).toMatchObject([
            { from: 4, ref: 'fill', replayed: true },
        ]);
        expect(run.sent.at(-1)).toMatchObject({ at: 4, type: 'started' });
    });

    test('is refused when the script throws on the way', () => {
        const run = conduct(
            `
export async function arrange() {
    await cue('a', { bars: 4 });
    throw new Error('no b today');
    await cue('b', { bars: 4 });
}
`,
            -0.5,
            100,
            [],
            5,
        );
        expect(errors(run)).toEqual(['no b today']);
        expect(run.ofType('started')).toEqual([]);
    });

    test('is refused when no cue plays on its line', () => {
        const run = conduct(LINEAR, -0.5, 100, [], 2);
        expect(errors(run)).toEqual([
            'The song never plays a cue or queue on line 2.',
        ]);
        expect(run.ofType('started')).toEqual([]);
    });

    test('is refused past its most cues by a script that never gets there', () => {
        const run = conduct(
            `
export async function arrange() {
    await loopUntil(() => false, async () => {
        await cue('a', { bars: 1 });
    });
    await cue('b', { bars: 4 });
}
`,
            -0.5,
            100,
            [],
            6,
            undefined,
            40,
        );
        expect(errors(run)).toEqual([
            'The song plays over 40 cues before line 6, so it never gets there.',
        ]);
        expect(run.cues()).toHaveLength(41);
    });

    test(`is refused past ${SEEK_MAX_CUES} cues`, () => {
        // A loop that never ends, cueing a bar a pass.
        let cues = 0;
        let at = 0;
        const refusal = seekLine(
            {
                advance: () => {
                    cues++;
                    at++;
                },
                closed: () => false,
                cues: () => cues,
                landed: () => null,
                nextWait: () => at,
            },
            6,
        );
        expect(refusal).toBe(
            `The song plays over ${SEEK_MAX_CUES} cues before line 6, so it never gets there.`,
        );
        expect(cues).toBe(SEEK_MAX_CUES + 1);
    });
});
