import type { DslExecuteRequest } from '../../../shared/ipcTypes';
import { afterAll, describe, expect, test } from 'vitest';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const patch = (bass: string, lead: string) =>
    `bass: $saw('${bass}')\n\nlead: $sine('${lead}')\n`;

const BUFFER_TEXT = patch('c2', 'c4');
const SCENES = {
    drop: patch('c3', 'e4'),
    intro: patch('a1', 'g4'),
};

const SONG = `
scope('bass', 'lead');
export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue('drop', { bars: 4 });
}
`;

const songRuns = (runs: DslExecuteRequest[]) => runs.filter((run) => run.song);

describe('a song starting and reloading', () => {
    test('over another patch, counts its bars from the restart its first cue makes', async () => {
        const song = songHarness({
            bar: 57.3,
            file: '/ws/other.sl',
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        expect(await song.player.start(FILE, SONG)).toBeNull();
        await settle();
        await song.advance(57.3);
        expect(songRuns(song.runs)).toMatchObject([{ song: { cue: 0 } }]);
        expect(songRuns(song.runs)[0].atBar).toBeUndefined();
        await song.advance(57.9);
        expect(song.player.state().startBar).toBeNull();
        // The switch lands on the next bar and restarts the transport.
        await song.advance(0.02);
        expect(song.player.state()).toMatchObject({
            cue: { label: 'intro' },
            startBar: 0,
            status: 'playing',
        });
        await song.advance(7.2);
        expect(songRuns(song.runs).at(-1)).toMatchObject({
            atBar: 8,
            song: { cue: 1 },
        });
    });

    test('from a stopped transport, plays on when its first cue fails and shows it from bar 0', async () => {
        const song = songHarness({
            file: FILE,
            scenes: { drop: SCENES.drop },
        });
        await song.player.start(FILE, SONG);
        await settle();
        await song.advance(0);
        expect(songRuns(song.runs)).toMatchObject([{ song: { cue: 0 } }]);
        song.reading.playing = true;
        await song.advance(0.05);
        expect(song.player.state()).toMatchObject({
            cue: {
                at: 0,
                error: 'No scene or history node is named intro',
                label: 'intro',
            },
            startBar: 0,
        });
        await song.advance(7.2);
        expect(songRuns(song.runs).at(-1)).toMatchObject({
            atBar: 8,
            source: patch('c3', 'e4'),
        });
        song.reading.playing = false;
        await song.advance(7.4);
        expect(song.player.state().status).toBe('stopped');
    });

    test('queue launches from where the script stands, not two bars early', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        await song.player.start(
            FILE,
            `
scope('bass');
export async function arrange() {
    await cue('intro', { bars: 4 });
    queue('drop', { on: 'nextBar' });
}
`,
        );
        await settle();
        await song.advance(4.5);
        await song.advance(7.05);
        await song.advance(8.2);
        expect(songRuns(song.runs).map((run) => run.atBar)).toEqual([5, 9]);
    });

    test('a launch with bars hides the cue under it, then the arrangement comes back', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        await song.player.start(
            FILE,
            `
scope('bass', 'lead');
export async function arrange() {
    await cue('intro', { bars: 4 });
    queue('drop', { bars: 2, on: 'nextBar' });
    await cue('intro', { bars: 8 });
}
`,
        );
        await settle();
        await song.advance(4.5);
        await song.advance(7.05);
        await song.advance(9.2);
        expect(song.player.state().cue).toMatchObject({
            at: 4,
            bars: 2,
            label: 'drop',
        });
        await song.advance(10.05);
        await song.advance(11.2);
        expect(
            songRuns(song.runs).map(({ atBar, source }) => [atBar, source]),
        ).toEqual([
            [5, SCENES.intro],
            [9, SCENES.drop],
            [11, SCENES.intro],
        ]);
        expect(song.player.state().cue).toMatchObject({
            at: 4,
            bars: 8,
            label: 'intro',
        });
    });

    test('a reload carries the launch that plays', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        const script = `
scope('bass', 'lead');
export async function arrange() {
    await cue('intro', { bars: 4 });
    queue('drop', { on: 'nextBar' });
}
`;
        await song.player.start(FILE, script);
        await settle();
        await song.advance(4.5);
        await song.advance(7.05);
        await song.advance(10.5);
        expect(await song.player.start(FILE, script)).toBeNull();
        await settle();
        await song.advance(10.6);
        await song.advance(14.2);
        expect(
            songRuns(song.runs).map(({ atBar, source }) => [atBar, source]),
        ).toEqual([
            [5, SCENES.intro],
            [9, SCENES.drop],
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { at: 4, bars: null, label: 'drop' },
            status: 'ended',
        });
    });

    test('a reload whose script throws on the way leaves the song playing', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        await song.player.start(FILE, SONG);
        await settle();
        await song.advance(11.2);
        const refusal = await song.player.start(
            FILE,
            SONG.replace("cue('drop', { bars: 4 })", "cue('drop', { bar: 4 })"),
        );
        expect(refusal).toMatchObject({
            line: 5,
            message: 'cue() takes { bars }, a number above 0',
        });
        expect(song.player.state()).toMatchObject({
            error: null,
            status: 'playing',
        });
        await song.advance(12.2);
        expect(songRuns(song.runs).map((run) => run.song)).toEqual([
            { cue: 0, runId: 1 },
            { cue: 1, runId: 1 },
        ]);
    });

    test('a reload in the last moment before a cue leaves the cue the old run queued', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: SCENES,
        });
        await song.player.start(FILE, SONG);
        await settle();
        await song.advance(12.2);
        expect(songRuns(song.runs).map((run) => run.atBar)).toEqual([5, 13]);
        await song.advance(12.95);
        expect(await song.player.start(FILE, SONG)).toBeNull();
        await settle();
        await song.advance(12.97);
        await song.advance(13.5);
        expect(songRuns(song.runs).map((run) => run.atBar)).toEqual([5, 13]);
        expect(song.player.state().cue).toMatchObject({ label: 'drop' });
    });
});
