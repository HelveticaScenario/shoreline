import { afterAll, describe, expect, test } from 'vitest';
import type { DslExecuteRequest } from '../../../shared/ipcTypes';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const patch = (bass: string) => `bass: $saw('${bass}')\n`;

const BUFFER_TEXT = patch('c2');
const SCENES = { drop: patch('c3'), intro: patch('a1') };

const SONG = `
scope('bass');
midi.note(36, { device: 'pads' }).onPress(() => queue('drop', { on: 'nextBar' }));
export async function arrange() {
    await cue('intro', { bars: 8 });
}
`;

/** A press of note 36 on the Pads at engine bar `bar`. */
const press = (bar: number, number = 36): SongMidiEvent => ({
    bar,
    channel: 1,
    device: 'Big Pads',
    kind: 'press',
    number,
    value: 100,
});

const songRuns = (runs: DslExecuteRequest[]) =>
    runs.filter((run) => run.song).map(({ atBar, source }) => [atBar, source]);

/** A song of `script` started at engine bar 4.5, so song bar 0 is engine bar 5. */
async function playing(script = SONG) {
    const song = songHarness({
        bar: 4.5,
        file: FILE,
        playing: BUFFER_TEXT,
        scenes: SCENES,
    });
    expect(await song.player.start(FILE, script)).toBeNull();
    await settle();
    await song.advance(4.5);
    const sentMidi = () =>
        song.posted.flatMap((msg) =>
            msg.type === 'midi' ? [[msg.runId, msg.position]] : [],
        );
    return { ...song, sentMidi };
}

describe('MIDI reaching a song the app plays', () => {
    test('lists its bindings in the state, and none once stopped', async () => {
        const song = await playing();
        expect(song.player.state().midi).toEqual([
            { device: 'pads', kind: 'note', number: 36 },
        ]);
        song.player.stopNow();
        expect(song.states.at(-1)?.midi).toEqual([]);
    });

    test('a press launches its scene at the song bar after it', async () => {
        const song = await playing();
        await song.advance(6.3);
        song.player.midi(press(6.3));
        await settle();
        expect(song.sentMidi()).toEqual([[1, expect.closeTo(1.3)]]);
        expect(songRuns(song.runs)).toEqual([
            [5, SCENES.intro],
            [7, SCENES.drop],
        ]);
    });

    test('a press stamped before the song began, or matching nothing, is dropped', async () => {
        const song = await playing();
        song.player.midi(press(4.9));
        song.player.midi(press(5.5, 37));
        song.player.midi({ ...press(5.5), device: 'Keys' });
        expect(song.sentMidi()).toEqual([]);
    });

    test('nothing reaches a song that has no start bar yet', async () => {
        const song = songHarness({ file: FILE, scenes: SCENES });
        await song.player.start(FILE, SONG);
        await settle();
        expect(song.player.state()).toMatchObject({ startBar: null });
        song.player.midi(press(0.5));
        expect(song.posted.some(({ type }) => type === 'midi')).toBe(false);
    });

    test('a reload listens with the new run’s bindings only', async () => {
        const song = await playing();
        await song.player.start(
            FILE,
            SONG.replace('midi.note(36', 'midi.note(38'),
        );
        await settle();
        expect(song.player.state().midi).toEqual([
            { device: 'pads', kind: 'note', number: 38 },
        ]);
        song.player.midi(press(6.1));
        song.player.midi(press(6.2, 38));
        expect(song.sentMidi()).toEqual([[2, expect.closeTo(1.2)]]);
    });

    test('a run that failed listens to nothing', async () => {
        const song = await playing(`
scope('bass');
midi.note(36).onPress(() => {
    while (true) {}
});
export async function arrange() {
    await cue('intro', { bars: 8 });
}
`);
        song.player.midi(press(5.5));
        await settle();
        expect(song.player.state()).toMatchObject({
            midi: [],
            status: 'error',
        });
        song.player.midi(press(5.6));
        expect(song.sentMidi()).toHaveLength(1);
    });

    test('a press while a reload catches up reaches both runs, and the new one plays it', async () => {
        const song = await playing();
        await song.advance(6.3);
        const post = song.posted.push.bind(song.posted);
        song.posted.push = (...msgs) => {
            if (msgs.some((msg) => msg.type === 'run' && msg.runId === 2)) {
                queueMicrotask(() => song.player.midi(press(6.3)));
            }
            return post(...msgs);
        };
        expect(await song.player.start(FILE, SONG)).toBeNull();
        await settle();
        expect(song.sentMidi()).toEqual([
            [1, expect.closeTo(1.3)],
            [2, expect.closeTo(1.3)],
        ]);
        await song.advance(6.4);
        expect(songRuns(song.runs).at(-1)).toEqual([7, SCENES.drop]);
    });

    test('a reload’s run gets every press the song heard', async () => {
        const song = await playing();
        await song.advance(6.3);
        song.player.midi(press(6.3));
        song.player.midi(press(6.4, 37));
        await settle();
        expect(await song.player.start(FILE, SONG)).toBeNull();
        const run = song.posted.findLast((msg) => msg.type === 'run');
        expect(run).toMatchObject({
            presses: [{ event: press(6.3), position: expect.closeTo(1.3) }],
            runId: 2,
        });
    });

    test('an event no engine stamped takes the bar it arrives at', async () => {
        const song = await playing();
        await song.advance(6.3);
        const { bar: _, ...unstamped } = press(0);
        song.player.midi(unstamped);
        expect(song.sentMidi()).toEqual([[1, expect.closeTo(1.3)]]);
    });

    test('a handler’s error clears once it runs cleanly', async () => {
        const song = await playing(`
scope('bass');
midi.note(36).onPress((velocity) => {
    if (velocity > 64) {
        throw new Error('too loud');
    }
});
export async function arrange() {
    await cue('intro', { bars: 8 });
}
`);
        song.player.midi(press(5.5));
        await settle();
        expect(song.player.state().error).toMatchObject({
            message: 'too loud',
        });
        song.player.midi({ ...press(5.6), value: 20 });
        await settle();
        expect(song.player.state()).toMatchObject({
            error: null,
            status: 'playing',
        });
    });

    test('a handler that throws shows its error, and the song plays on', async () => {
        const song = await playing(`
scope('bass');
midi.note(36).onPress(() => {
    throw new Error('no such pad');
});
export async function arrange() {
    await cue('intro', { bars: 8 });
}
`);
        song.player.midi(press(5.5));
        await settle();
        expect(song.player.state()).toMatchObject({
            error: { line: 4, message: 'no such pad' },
            midi: [{ kind: 'note', number: 36 }],
            status: 'playing',
        });
    });
});
