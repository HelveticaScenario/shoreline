import { afterAll, describe, expect, test } from 'vitest';
import type { DslExecuteRequest } from '../../../shared/ipcTypes';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const patch = (bass: string, lead = 'c4') =>
    `bass: $saw('${bass}')\n\nlead: $sine('${lead}')\n`;

const BUFFER_TEXT = patch('c2');
const SCENES = {
    a: patch('a1', 'a4'),
    b: patch('b1', 'b4'),
    c: patch('c3', 'c5'),
    d: patch('d3', 'd5'),
    fill: patch('f3', 'f5'),
};

const ABC = `
scope('bass', 'lead');
export async function arrange() {
    await cue('a', { bars: 8 });
    await cue('b', { bars: 4 });
    await cue('c', { bars: 4 });
}
`;

/** A press of note 36 on the Pads at engine bar `bar`. */
const press = (bar: number): SongMidiEvent => ({
    bar,
    channel: 1,
    device: 'Big Pads',
    kind: 'press',
    number: 36,
    value: 100,
});

/** The song's runs as [song bar, scene]; song bar 0 is engine bar 5. */
const played = (runs: DslExecuteRequest[]) =>
    runs
        .filter((run) => run.song)
        .map(({ atBar, source }) => [
            (atBar ?? NaN) - 5,
            Object.entries(SCENES).find(([, text]) => text === source)?.[0] ??
                source,
        ]);

/** A song of `script` started at engine bar 4.5, so song bar 0 is engine bar 5. */
async function playing(script = ABC) {
    const song = songHarness({
        bar: 4.5,
        file: FILE,
        playing: BUFFER_TEXT,
        scenes: SCENES,
    });
    expect(await song.player.start(FILE, script)).toBeNull();
    await settle();
    await song.advance(4.5);
    /** Moves the transport to song bar `bar`. */
    const at = (bar: number) => song.advance(bar + 5);
    return { ...song, at, played: () => played(song.runs) };
}

describe('Hold', () => {
    test("in a cue's last bar keeps it, over the next cue that waits, until Resume", async () => {
        const song = await playing();
        await song.at(7.2);
        expect(song.played()).toEqual([
            [0, 'a'],
            [8, 'b'],
        ]);
        await song.player.hold(FILE, 'NextBar');
        expect(song.played().at(-1)).toEqual([8, 'a']);
        expect(song.player.state()).toMatchObject({
            held: false,
            next: null,
            time: {
                next: { arranged: 8, holds: 'before', rate: 0, song: 8 },
                now: { arranged: 0, rate: 1, song: 0 },
            },
        });
        await song.at(8);
        expect(song.states.at(-1)).toMatchObject({
            cue: { at: 0, line: 4 },
            held: true,
        });
        await song.at(20.5);
        expect(song.played()).toHaveLength(3);
        await song.player.resume(FILE, 'NextBar');
        expect(song.played().at(-1)).toEqual([21, 'b']);
        await song.at(24.5);
        expect(song.played().at(-1)).toEqual([25, 'c']);
        await song.at(25);
        expect(song.player.state()).toMatchObject({
            cue: { at: 12, line: 6 },
            held: false,
        });
    });

    test('supersedes a waiting cue of a map with the patch the held cue plays as', async () => {
        const song = await playing(`
scope('bass', 'lead');
export async function arrange() {
    await cue('a', { bars: 4 });
    await cue({ bass: 'b' }, { bars: 4 });
}
`);
        await song.at(3.3);
        expect(song.played().at(-1)).toEqual([4, patch('b1', 'a4')]);
        await song.player.hold(FILE, 'NextBeat');
        expect(song.played().at(-1)).toEqual([3.5, 'a']);
        await song.at(9);
        expect(song.player.state()).toMatchObject({ cue: { at: 0 } });
        expect(song.played()).toHaveLength(3);
    });

    test('taken back by Resume before its bar submits nothing and changes nothing', async () => {
        const song = await playing();
        await song.at(1.5);
        await song.player.hold(FILE, 'NextBar');
        await song.player.resume(FILE, 'NextBar');
        expect(song.player.state().time).toEqual({
            next: null,
            now: { arranged: 0, rate: 1, song: 0 },
        });
        await song.at(7.5);
        expect(song.played()).toEqual([
            [0, 'a'],
            [8, 'b'],
        ]);
    });

    test('before the first cue holds it', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        expect(await song.player.start(FILE, ABC)).toBeNull();
        await song.player.hold(FILE, 'NextBar');
        await settle();
        await song.advance(30);
        expect(played(song.runs)).toEqual([[0, 'a']]);
        expect(song.player.state()).toMatchObject({
            cue: { line: 4 },
            held: true,
        });
    });

    test('lets a press end a loop at the pass the arrangement stands in', async () => {
        const song = await playing(`
scope('bass', 'lead');
const pad = midi.note(36, { device: 'pads' });
export async function arrange() {
    await loopUntil(pad, async () => {
        await cue('a', { bars: 4 });
    });
    await cue('b', { bars: 4 });
}
`);
        await song.at(1.5);
        await song.player.hold(FILE, 'NextBar');
        await song.at(10);
        song.player.midi(press(15));
        await settle();
        await song.at(11.5);
        await song.player.resume(FILE, 'NextBar');
        for (let bar = 12; bar <= 16; bar += 0.25) {
            await song.at(bar);
        }
        expect(song.played()).toEqual([
            [0, 'a'],
            [14, 'b'],
        ]);
    });

    test("plays a pad's launch at its next bar, the held cue coming back after it", async () => {
        const song = await playing(`
scope('bass', 'lead');
midi.note(36, { device: 'pads' }).onPress(() =>
    queue('fill', { bars: 1, on: 'nextBar' }),
);
export async function arrange() {
    await cue('a', { bars: 8 });
    await cue('b', { bars: 4 });
}
`);
        await song.at(1.5);
        await song.player.hold(FILE, 'NextBar');
        await song.at(4.3);
        song.player.midi(press(9.3));
        await settle();
        await song.at(4.5);
        await song.at(5.5);
        await song.at(12);
        expect(song.played()).toEqual([
            [0, 'a'],
            [5, 'fill'],
            [6, 'a'],
        ]);
    });

    test('holds the same cue across a reload', async () => {
        const song = await playing();
        await song.at(2.5);
        await song.player.hold(FILE, 'NextBar');
        await song.at(5);
        expect(await song.player.start(FILE, ABC)).toBeNull();
        await settle();
        await song.at(20);
        expect(song.played()).toEqual([[0, 'a']]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 0, line: 4 },
            held: true,
            runId: 2,
        });
    });
});

describe('Step', () => {
    test('names the next cue in time and lands held on it at the next bar', async () => {
        const song = await playing();
        await song.at(1.5);
        expect(song.player.state().next).toBeNull();
        expect(await song.player.step(FILE, 'NextBar')).toBeNull();
        await settle();
        expect(song.played().at(-1)).toEqual([2, 'b']);
        expect(song.player.state()).toMatchObject({
            next: { at: 8, line: 5 },
        });
        await song.at(12);
        expect(song.player.state()).toMatchObject({
            cue: { at: 8, line: 5 },
            held: true,
        });
        expect(song.played()).toHaveLength(2);
    });

    test('twice before the first lands moves one cue further at the same bar', async () => {
        const song = await playing();
        await song.at(1.5);
        await song.player.step(FILE, 'NextBar');
        await settle();
        await song.at(1.6);
        expect(await song.player.step(FILE, 'NextBar')).toBeNull();
        await settle();
        expect(song.played().slice(-2)).toEqual([
            [2, 'b'],
            [2, 'c'],
        ]);
        await song.at(3);
        expect(song.player.state().cue).toMatchObject({ at: 12, line: 6 });
    });

    test('while held moves on cue by cue, and Resume plays on from the landing', async () => {
        const song = await playing();
        await song.at(1.5);
        await song.player.hold(FILE, 'NextBar');
        await song.at(4.5);
        await song.player.step(FILE, 'NextBeat');
        await settle();
        expect(song.played().at(-1)).toEqual([4.75, 'b']);
        await song.at(6);
        await song.player.resume(FILE, 'NextBar');
        await song.at(10.2);
        expect(song.played().at(-1)).toEqual([11, 'c']);
    });

    test('taken back after the conductor decided its loop pass keeps that decision, and a reload agrees', async () => {
        const script = `
scope('bass', 'lead');
const pad = midi.note(36, { device: 'pads' });
export async function arrange() {
    await loopUntil(pad, async () => {
        await cue('a', { bars: 8 });
    });
    await cue('b', { bars: 4 });
}
`;
        const heard = async (reloading: boolean) => {
            const song = await playing(script);
            await song.at(3.3);
            await song.player.step(FILE, 'NextBar');
            await settle();
            await song.at(3.4);
            await song.player.resume(FILE, 'NextBar');
            await song.at(6);
            song.player.midi(press(11));
            await settle();
            for (let bar = 6; bar <= 17; bar += 0.25) {
                await song.at(bar);
                if (reloading && bar === 9) {
                    expect(await song.player.start(FILE, script)).toBeNull();
                    await settle();
                }
            }
            return song.played();
        };
        const unloaded = await heard(false);
        expect(unloaded.filter(([, scene]) => scene === 'b')).toEqual([
            [16, 'b'],
        ]);
        expect(await heard(true)).toEqual(unloaded);
    });

    test('after the last cue does nothing and says so', async () => {
        const song = await playing(`
scope('bass', 'lead');
export async function arrange() {
    await cue('a', { bars: 4 });
}
`);
        await song.at(2.5);
        expect(song.player.state().status).toBe('ended');
        expect(await song.player.step(FILE, 'NextBar')).toEqual({
            message: 'The song has no cue after this one.',
        });
        expect(song.player.state().time?.next).toBeNull();
    });

    test("of another patch's song does nothing", async () => {
        const song = await playing();
        expect(await song.player.step('/ws/other.sl', 'NextBar')).toBeNull();
        await song.player.hold('/ws/other.sl', 'NextBar');
        expect(song.player.state().time?.next).toBeNull();
    });
});
