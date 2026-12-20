import { afterAll, describe, expect, test } from 'vitest';
import type { DslExecuteRequest } from '../../../shared/ipcTypes';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const patch = (bass: string) => `bass: $saw('${bass}')\n`;

const BUFFER_TEXT = patch('c2');
const SCENES = {
    a: patch('a1'),
    b: patch('b1'),
    c: patch('c3'),
    d: patch('d3'),
    fill: patch('f3'),
};

/** Cue `c` is on line 6, `d` on line 7. */
const ABCD = `
scope('bass');
export async function arrange() {
    await cue('a', { bars: 8 });
    await cue('b', { bars: 4 });
    await cue('c', { bars: 4 });
    await cue('d', { bars: 4 });
}
`;

/** Cue `c` is on line 10; `arrange()` launches a fill over `b` and `c`. */
const LAUNCHING = `
scope('bass');
midi.note(36, { device: 'pads' }).onPress(() =>
    queue('fill', { bars: 4, on: 'nextBar' }),
);
export async function arrange() {
    await cue('a', { bars: 4 });
    queue('fill', { bars: 8, on: 'nextBar' });
    await cue('b', { bars: 4 });
    await cue('c', { bars: 4 });
}
`;

/** Cue `b` is on line 7, inside a loop over note 36; `d` on line 9, after it. */
const LOOPING = `
scope('bass');
const pad = midi.note(36, { device: 'pads' });
export async function arrange() {
    await loopUntil(pad, async () => {
        await cue('a', { bars: 4 });
        await cue('b', { bars: 4 });
    });
    await cue('d', { bars: 16 });
}
`;

/** A press of note 36 on the Pads at engine bar `bar`. */
const pad = (bar: number): SongMidiEvent => ({
    bar,
    channel: 1,
    device: 'Big Pads',
    kind: 'press',
    number: 36,
    value: 100,
});

const sceneOf = (source: string) =>
    Object.entries(SCENES).find(([, text]) => text === source)?.[0] ?? source;

/** The song's runs as [song bar, scene]; song bar 0 is engine bar 5. */
const played = (runs: DslExecuteRequest[]) =>
    runs
        .filter((run) => run.song)
        .map(({ atBar, source }) => [(atBar ?? NaN) - 5, sceneOf(source)]);

async function playing(script = ABCD) {
    const song = songHarness({
        bar: 4.5,
        file: FILE,
        playing: BUFFER_TEXT,
        scenes: SCENES,
    });
    expect(await song.player.start(FILE, script)).toBeNull();
    await settle();
    await song.advance(4.5);
    const at = (bar: number) => song.advance(bar + 5);
    return { ...song, at, played: () => played(song.runs) };
}

describe('Run from Cursor', () => {
    test('starts a stopped song at the cue on the line', async () => {
        const song = songHarness({ file: FILE, scenes: SCENES });
        expect(await song.player.seek(FILE, ABCD, 6)).toBeNull();
        await settle();
        expect(song.runs.map(({ source }) => sceneOf(source))).toEqual(['c']);
        expect(song.player.state()).toMatchObject({
            cue: null,
            next: { at: 12, line: 6 },
            runId: 1,
            time: { next: null, now: { arranged: 12, rate: 1, song: 0 } },
        });
    });

    test('jumps a playing song to the cue at the next bar, the rest following', async () => {
        const song = await playing();
        await song.at(2.5);
        expect(await song.player.seek(FILE, ABCD, 6)).toBeNull();
        await settle();
        expect(song.played()).toEqual([
            [0, 'a'],
            [3, 'c'],
        ]);
        await song.at(3);
        expect(song.player.state()).toMatchObject({
            cue: { at: 12, line: 6 },
            held: false,
            runId: 2,
        });
        await song.at(6.2);
        expect(song.played().at(-1)).toEqual([7, 'd']);
    });

    test('lands a held song held on the cue', async () => {
        const song = await playing();
        await song.at(1.5);
        await song.player.hold(FILE, 'NextBar');
        await song.at(3.5);
        expect(await song.player.seek(FILE, ABCD, 5)).toBeNull();
        await settle();
        await song.at(20);
        expect(song.played()).toEqual([
            [0, 'a'],
            [4, 'b'],
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 8, line: 5 },
            held: true,
        });
        await song.player.resume(FILE, 'NextBar');
        await song.at(24.2);
        expect(song.played().at(-1)).toEqual([25, 'c']);
    });

    test('plays the script as it is now', async () => {
        const song = await playing();
        await song.at(1.5);
        const edited = ABCD.replace("cue('c'", "cue('fill'");
        expect(await song.player.seek(FILE, edited, 6)).toBeNull();
        await settle();
        expect(song.played().at(-1)).toEqual([2, 'fill']);
    });

    test('drops the launches of the run before and those made on the way', async () => {
        const song = await playing(LAUNCHING);
        await song.at(1.2);
        const press: SongMidiEvent = {
            bar: 6.2,
            channel: 1,
            device: 'Big Pads',
            kind: 'press',
            number: 36,
            value: 100,
        };
        song.player.midi(press);
        await settle();
        expect(song.played().at(-1)).toEqual([2, 'fill']);
        expect(await song.player.seek(FILE, LAUNCHING, 10)).toBeNull();
        await settle();
        await song.at(10);
        expect(song.played().slice(1)).toEqual([
            [2, 'fill'],
            [2, 'c'],
        ]);
        expect(song.player.state().cue).toMatchObject({ at: 8, line: 10 });
    });

    test('is refused when the line has no cue or the script throws on the way, the old run playing on', async () => {
        const song = await playing();
        await song.at(1.5);
        expect(await song.player.seek(FILE, ABCD, 3)).toEqual({
            message: 'The song never plays a cue or queue on line 3.',
        });
        const throwing = ABCD.replace(
            "    await cue('c'",
            "    throw new Error('no');\n    await cue('c'",
        );
        expect((await song.player.seek(FILE, throwing, 7))?.message).toMatch(
            /no/,
        );
        await settle();
        await song.at(7.5);
        expect(song.played()).toEqual([
            [0, 'a'],
            [8, 'b'],
        ]);
        expect(song.player.state()).toMatchObject({ runId: 1 });
    });

    test("carries its clock through a reload, which holds the run's cue", async () => {
        const song = await playing();
        await song.at(2.5);
        await song.player.seek(FILE, ABCD, 6);
        await settle();
        await song.at(4);
        expect(await song.player.start(FILE, ABCD)).toBeNull();
        await settle();
        await song.at(6.2);
        expect(song.played()).toEqual([
            [0, 'a'],
            [3, 'c'],
            [7, 'd'],
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 12, line: 6 },
            runId: 3,
        });
    });

    test('lands on a launch arrange() queues on the line', async () => {
        const song = await playing(LAUNCHING);
        await song.at(1.2);
        expect(await song.player.seek(FILE, LAUNCHING, 8)).toBeNull();
        await settle();
        await song.at(2);
        expect(song.played().at(-1)).toEqual([2, 'fill']);
        expect(song.player.state().cue).toMatchObject({
            launch: true,
            line: 8,
        });
    });

    test('held by a Step before it lands, on the cue it lands on', async () => {
        const song = await playing();
        await song.at(2.5);
        await song.player.seek(FILE, ABCD, 6);
        await settle();
        expect(await song.player.step(FILE, 'NextBar')).toBeNull();
        await settle();
        await song.at(12);
        expect(song.played()).toEqual([
            [0, 'a'],
            [3, 'c'],
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 12, line: 6 },
            held: true,
        });
        expect(await song.player.step(FILE, 'NextBar')).toBeNull();
        await settle();
        expect(song.played().at(-1)).toEqual([13, 'd']);
    });

    test('is replayed by a reload as it went, its note loops ending after one pass', async () => {
        const song = await playing(LOOPING);
        await song.at(1.5);
        await song.player.seek(FILE, LOOPING, 9);
        await settle();
        await song.at(4);
        expect(await song.player.start(FILE, LOOPING)).toBeNull();
        await settle();
        for (let bar = 4; bar <= 14; bar += 0.5) {
            await song.at(bar);
        }
        expect(song.played()).toEqual([
            [0, 'a'],
            [2, 'd'],
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 8, line: 9 },
            runId: 3,
        });
    });

    test('hears a press made on its way at the bar its landing puts it, and a reload replays it', async () => {
        const song = await playing(LOOPING);
        await song.at(2.5);
        const push = song.posted.push.bind(song.posted);
        song.posted.push = (...msgs) => {
            if (msgs.some((msg) => msg.type === 'run' && msg.seek)) {
                song.player.midi(pad(7.5));
            }
            return push(...msgs);
        };
        await song.player.seek(FILE, LOOPING, 7);
        await settle();
        expect(song.posted.filter((msg) => msg.type === 'midi')).toEqual([
            expect.objectContaining({ position: 2.5, runId: 1 }),
            expect.objectContaining({ position: 3.5, runId: 2, song: 2.5 }),
        ]);
        await song.at(4);
        expect(await song.player.start(FILE, LOOPING)).toBeNull();
        await settle();
        for (let bar = 4; bar <= 8; bar += 0.5) {
            await song.at(bar);
        }
        expect(song.played()).toEqual([
            [0, 'a'],
            [3, 'b'],
            [7, 'd'],
        ]);
    });
});
