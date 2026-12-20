import { afterAll, describe, expect, test } from 'vitest';
import { closeCompiler, conduct, midiEvent } from './conductorHarness';

afterAll(closeCompiler);

const HOLD = `
export async function arrange() {
    await cue('a', { bars: 4 });
}
`;

const launched = (run: ReturnType<typeof conduct>) =>
    run.ofType('launch').map(({ from, ref }) => [ref, from]);

describe('MIDI in a song run', () => {
    test('calls each handler with the velocity or value, from the press’s bar', () => {
        const run = conduct(`
midi.note('c2')
    .onPress((velocity) => queue('press-' + velocity, { on: 'nextBar' }))
    .onRelease((...args) => queue('release-' + args.length, { on: 'nextBar' }));
midi.cc(74, { channel: 2 }).onChange((value) => queue('cc-' + value, { on: 'nextBeat' }));
${HOLD}`);
        run.midi(midiEvent('press', 36, { value: 90 }), 1.25);
        run.midi(midiEvent('release', 36), 1.5);
        run.midi(midiEvent('change', 74, { channel: 1, value: 7 }), 2);
        run.midi(midiEvent('change', 74, { channel: 2, value: 64 }), 2.5);
        run.midi(midiEvent('press', 37), 3);
        expect(launched(run)).toEqual([
            ['press-90', 1.25],
            ['release-0', 1.5],
            ['cc-64', 2.5],
        ]);
    });

    test('tells Main what it listens to, each binding once, as it changes', () => {
        const run = conduct(`
const kick = midi.note(36, { device: 'Pads' });
kick.onPress(() => {});
kick.onRelease(() => {});
midi.note('C2', { device: 'Pads' }).onPress(() => {});
midi.cc(1).onChange(() => {});
${HOLD}`);
        expect(run.ofType('listen').map(({ bindings }) => bindings)).toEqual([
            [{ device: 'Pads', kind: 'note', number: 36 }],
            [
                { device: 'Pads', kind: 'note', number: 36 },
                { kind: 'cc', number: 1 },
            ],
        ]);
        expect(run.sent.at(-1)).toEqual({ runId: 1, type: 'started' });
    });

    test('a queue after an await in a handler launches from the press', () => {
        const run = conduct(`
midi.note(36).onPress(async () => {
    await Promise.resolve();
    await null;
    queue('drop', { on: 'nextBar' });
});
${HOLD}`);
        run.clock(1);
        run.midi(midiEvent('press', 36), 2.7);
        expect(launched(run)).toEqual([['drop', 2.7]]);
    });

    test('a handler launches from its press in both clocks: the arrangement bar, and the song bar Main places it at', () => {
        const run = conduct(`
midi.note(36).onPress(() => queue('drop', { on: 'nextBar' }));
${HOLD}`);
        run.midi(midiEvent('press', 36), 2, 6.5);
        expect(run.ofType('launch')).toMatchObject([
            { from: 2, pressed: 6.5, ref: 'drop' },
        ]);
    });

    test('arrange’s own queue keeps the song’s time while handlers run', () => {
        const run = conduct(`
midi.note(36).onPress(() => queue('pad', { on: 'nextBar' }));
export async function arrange() {
    await cue('a', { bars: 4 });
    queue('mine', { on: 'nextBar' });
}
`);
        run.midi(midiEvent('press', 36), 1.5);
        run.clock(2);
        expect(launched(run)).toEqual([
            ['pad', 1.5],
            ['mine', 4],
        ]);
    });

    test('a throwing handler shows its line, stays bound and the run plays on', () => {
        const run = conduct(`
midi.note(36).onPress((velocity) => {
    if (velocity > 64) {
        throw new Error('too loud');
    }
    queue('soft', { on: 'nextBar' });
});
${HOLD}`);
        run.midi(midiEvent('press', 36, { value: 100 }), 1);
        run.midi(midiEvent('press', 36, { value: 20 }), 1.5);
        expect(run.ofType('handlerError')).toEqual([
            { line: 4, message: 'too loud', runId: 1, type: 'handlerError' },
        ]);
        expect(launched(run)).toEqual([['soft', 1.5]]);
        expect(run.ofType('error')).toEqual([]);
    });

    test('cue() and loopUntil() in a handler throw, as handler errors', () => {
        const run = conduct(`
midi.note(36).onPress(() => cue('a', { bars: 1 }));
midi.note(37).onPress(() => loopUntil(() => true, async () => {}));
${HOLD}`);
        run.midi(midiEvent('press', 36), 1);
        run.midi(midiEvent('press', 37), 1);
        expect(run.ofType('handlerError').map((m) => m.message)).toEqual([
            'cue() belongs to arrange(); a MIDI handler launches scenes with queue()',
            'loopUntil() belongs to arrange(); a MIDI handler launches scenes with queue()',
        ]);
        expect(run.cues()).toHaveLength(1);
    });

    test('a runaway handler ends the run with an error', () => {
        const run = conduct(`
midi.note(36).onPress(() => {
    while (true) {}
});
${HOLD}`);
        run.midi(midiEvent('press', 36), 1);
        expect(run.ofType('error')).toEqual([
            expect.objectContaining({
                message: expect.stringContaining('ran for over 100 ms'),
            }),
        ]);
        const before = run.sent.length;
        run.midi(midiEvent('press', 36), 2);
        expect(run.sent).toHaveLength(before);
    });

    test('handlers outlive arrange(), and an abort ends them', () => {
        const run = conduct(`
midi.note(36).onPress(() => queue('b', { on: 'nextBar' }));
export async function arrange() {}
`);
        expect(run.ofType('ended')).toHaveLength(1);
        run.midi(midiEvent('press', 36), 3);
        expect(launched(run)).toEqual([['b', 3]]);
        run.conductor.handle({ runId: 1, type: 'abort' });
        const before = run.sent.length;
        run.midi(midiEvent('press', 36), 4);
        expect(run.sent).toHaveLength(before);
    });

    test.each([
        ['midi.note(200)', 'MIDI note 200 is outside 0–127'],
        ["midi.note('h2')", "'h2' is not a note name like 'c4' or 'f#3'"],
        ['midi.note(36, { channel: 0 })', 'channel'],
        ["midi.note(36, { device: '' })", 'device'],
        ['midi.cc(1.5)', 'controller number'],
        ["midi.cc('mod')", 'controller number'],
        ['midi.note(36).onPress(5)', 'onPress() takes a function'],
    ])('%s throws at its line', (call, message) => {
        const run = conduct(`\n${call};\n${HOLD}`);
        expect(run.sent).toEqual([
            expect.objectContaining({
                line: 2,
                message: expect.stringContaining(message),
                type: 'error',
            }),
        ]);
    });

    test('listens to at most 128 notes and controllers', () => {
        const run = conduct(`
for (let n = 0; n < 128; n++) {
    midi.note(n).onPress(() => {});
}
midi.note(0).onRelease(() => {});
midi.cc(1).onChange(() => {});
${HOLD}`);
        expect(run.ofType('error')).toEqual([
            expect.objectContaining({
                message: 'A song listens to at most 128 notes and controllers',
            }),
        ]);
    });
});

describe('loopUntil over a note', () => {
    const LOOP = `
export async function arrange() {
    await loopUntil(midi.note(36), async () => {
        await cue('verse', { bars: 4 });
    });
    await cue('outro', { bars: 4 });
}
`;

    test('finishes the pass whose decision bar came before the press', () => {
        const run = conduct(LOOP);
        expect(run.ofType('listen').at(-1)?.bindings).toEqual([
            { kind: 'note', number: 36 },
        ]);
        run.clock(3);
        run.midi(midiEvent('press', 36), 3.05);
        run.clock(7.25);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['verse', 0],
            ['verse', 4],
            ['outro', 8],
        ]);
        expect(run.ofType('listen').at(-1)?.bindings).toEqual([]);
    });

    test('ignores a release, another note, and a press before the loop began', () => {
        const run = conduct(`
export async function arrange() {
    await cue('intro', { bars: 4 });
    await loopUntil(midi.note(36), async () => {
        await cue('verse', { bars: 4 });
    });
}
`);
        run.midi(midiEvent('press', 36), 0.5);
        run.clock(2);
        run.midi(midiEvent('release', 36), 3);
        run.midi(midiEvent('press', 37), 3);
        run.clock(3);
        run.clock(7.25);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['intro', 0],
            ['verse', 4],
            ['verse', 8],
        ]);
    });

    test('plays a first pass after a press in the bars before it began', () => {
        const run = conduct(`
export async function arrange() {
    await cue('intro', { bars: 8 });
    await loopUntil(midi.note(36), async () => {
        await cue('verse', { bars: 8 });
    });
    await cue('outro', { bars: 4 });
}
`);
        run.clock(6);
        run.midi(midiEvent('press', 36), 6.5);
        run.clock(7.25);
        run.midi(midiEvent('press', 36), 9);
        run.clock(15.25);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['intro', 0],
            ['verse', 8],
            ['outro', 16],
        ]);
    });

    test('counts a press stamped before the decision bar that arrives late', () => {
        const run = conduct(LOOP);
        run.clock(3.1);
        run.midi(midiEvent('press', 36), 2.9);
        run.clock(3.25);
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['verse', 0],
            ['outro', 4],
        ]);
    });

    test('a reload’s run leaves the loops the song already left', () => {
        const run = conduct(
            `
export async function arrange() {
    await cue('intro', { bars: 8 });
    await loopUntil(midi.note(36), async () => {
        await cue('verse', { bars: 8 });
    });
    await cue('outro', { bars: 8 });
}
`,
            22,
            100,
            [{ event: midiEvent('press', 36), position: 14, song: 14 }],
        );
        expect(run.cues().map(([ref, at]) => [ref, at])).toEqual([
            ['intro', 0],
            ['verse', 8],
            ['outro', 16],
        ]);
        expect(run.ofType('error')).toEqual([]);
    });
});

describe('a handler that threw', () => {
    test('tells Main once every handler that threw has run cleanly', () => {
        const run = conduct(`
midi.note(36).onPress((velocity) => {
    if (velocity > 64) {
        throw new Error('too loud');
    }
});
midi.note(37).onPress(() => {});
${HOLD}`);
        run.midi(midiEvent('press', 37), 0.5);
        expect(run.ofType('handlersRecovered')).toEqual([]);
        run.midi(midiEvent('press', 36, { value: 100 }), 1);
        run.midi(midiEvent('press', 37), 1.5);
        expect(run.ofType('handlersRecovered')).toEqual([]);
        run.midi(midiEvent('press', 36, { value: 20 }), 2);
        expect(run.ofType('handlersRecovered')).toEqual([
            { runId: 1, type: 'handlersRecovered' },
        ]);
    });
});
