import type { DslExecuteRequest } from '../../../shared/ipcTypes';
import { afterAll, describe, expect, test } from 'vitest';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const patch = (bass: string, lead: string, pad = "$tri('c3')") =>
    `bass: $saw('${bass}')\n\nlead: $sine('${lead}')\n\npad: ${pad}\n`;

const BUFFER_TEXT = patch('c2', 'c4');
const SCENES = {
    drop: patch('c3', 'e4', "$tri('g3')"),
    intro: patch('a1', 'g4', "$tri('d3')"),
};

const SONG = `
scope('bass', 'lead');
export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue('drop', { bars: 4 });
}
`;

async function started(script = SONG, bar = 4.5) {
    const song = songHarness({
        bar,
        file: FILE,
        playing: BUFFER_TEXT,
        scenes: SCENES,
    });
    const refusal = await song.player.start(FILE, script);
    await settle();
    await song.advance(bar);
    return { ...song, refusal };
}

/** The song runs, without the buffer run that played before. */
const songRuns = (runs: DslExecuteRequest[]) => runs.filter((run) => run.song);

describe('SongPlayer', () => {
    test('plays its first cue in the slots it owns at the next bar', async () => {
        const { player, refusal, runs } = await started();
        expect(refusal).toBeNull();
        expect(songRuns(runs)).toEqual([
            {
                atBar: 5,
                filePath: FILE,
                song: { cue: 0, runId: 1 },
                source: patch('a1', 'g4'),
                sourceId: 'buffer-1',
                trigger: 'NextBar',
            },
        ]);
        expect(player.state()).toMatchObject({
            owned: ['bass', 'lead'],
            startBar: 5,
            status: 'playing',
        });
    });

    test('submits each cue once, a bar ahead of its start', async () => {
        const song = await started();
        await song.advance(11.5);
        expect(songRuns(song.runs)).toHaveLength(1);
        await song.advance(12.2);
        await song.advance(12.4);
        expect(songRuns(song.runs).map((run) => run.atBar)).toEqual([5, 13]);
        expect(songRuns(song.runs)[1].source).toBe(patch('c3', 'e4'));
        await song.advance(15.5);
        expect(song.player.state().status).toBe('ended');
    });

    test("leaves a buffer run's other slots alone and plays the song's in its own", async () => {
        const song = await started();
        const run = await song.userRun(patch('c2', 'c4', "$tri('b3')"));
        expect(run.source).toBe(patch('a1', 'g4', "$tri('b3')"));
        expect(run.editorSource).toBe(patch('c2', 'c4', "$tri('b3')"));
        expect(song.player.state().detached).toEqual([]);
    });

    test('detaches an owned slot a buffer run changes, and re-attaches it', async () => {
        const song = await started();
        const run = await song.userRun(patch('f2', 'c4'));
        expect(run.source).toBe(patch('f2', 'g4'));
        expect(song.player.state().detached).toEqual(['bass']);
        await song.advance(12.2);
        expect(songRuns(song.runs).at(-1)!.source).toBe(patch('f2', 'e4'));

        await song.player.reattach(FILE, 'bass');
        expect(song.player.state().detached).toEqual([]);
        expect(songRuns(song.runs).at(-1)).toMatchObject({
            song: { cue: 1 },
            source: patch('c3', 'e4'),
        });
    });

    test('hands its slots back on Stop, then plays nothing more', async () => {
        const song = await started();
        await song.player.stop(FILE, 'NextBeat');
        expect(songRuns(song.runs).at(-1)).toEqual({
            filePath: FILE,
            song: { runId: 1 },
            source: BUFFER_TEXT,
            sourceId: 'buffer-1',
            trigger: 'NextBeat',
        });
        expect(song.player.state().status).toBe('stopped');
        await song.advance(12.2);
        expect(songRuns(song.runs)).toHaveLength(2);
    });

    test('ends at once when the transport stops', async () => {
        const song = await started();
        await song.advance(6);
        song.reading.playing = false;
        await song.advance(6);
        expect(song.player.state().status).toBe('stopped');
        expect(songRuns(song.runs)).toHaveLength(1);
    });

    test('shows why a cue of a scene the history lacks did not play', async () => {
        const song = await started(`
scope('bass');
export async function arrange() {
    await cue('nowhere', { bars: 4 });
}
`);
        await song.advance(5.2);
        expect(songRuns(song.runs)).toEqual([]);
        expect(song.player.state().cue).toMatchObject({
            error: 'No scene or history node is named nowhere',
            label: 'nowhere',
            line: 4,
        });
    });

    test('shows why the engine refused a cue, its slots holding what played', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            refuse: "'e4'",
            scenes: SCENES,
        });
        await song.player.start(FILE, SONG);
        await settle();
        await song.advance(12.2);
        await song.advance(13.1);
        expect(songRuns(song.runs).map((run) => run.song)).toEqual([
            { cue: 0, runId: 1 },
        ]);
        expect(song.player.state()).toMatchObject({
            cue: { error: 'The patch was refused', label: 'drop' },
            status: 'playing',
        });
    });

    test('reloads without a gap, playing the cue it reaches only when it differs', async () => {
        const song = await started();
        await song.advance(7);
        const reloaded = SONG.replace("cue('drop'", "cue('intro'");
        expect(await song.player.start(FILE, reloaded)).toBeNull();
        await settle();
        await song.advance(7.2);
        expect(songRuns(song.runs)).toHaveLength(1);
        await song.advance(12.2);
        await song.advance(12.4);
        expect(songRuns(song.runs).map((run) => run.song)).toEqual([
            { cue: 0, runId: 1 },
            { cue: 1, runId: 2 },
        ]);
    });

    test('refuses a script that does not parse or exports no arrange()', async () => {
        const song = songHarness({ file: FILE, scenes: SCENES });
        expect(await song.player.start(FILE, 'scope(\n')).toMatchObject({
            line: 2,
        });
        expect(await song.player.start(FILE, "scope('bass');\n")).toEqual({
            message: 'The song exports no arrange() function.',
        });
        expect(song.player.state().status).toBe('stopped');
    });

    test('starts a stopped transport with its first cue, counting bars from there', async () => {
        const song = songHarness({ file: FILE, scenes: SCENES });
        await song.player.start(FILE, SONG);
        await settle();
        await song.advance(0);
        expect(songRuns(song.runs)).toMatchObject([
            { song: { cue: 0 }, trigger: 'NextBar' },
        ]);
        expect(songRuns(song.runs)[0].atBar).toBeUndefined();
        song.reading.playing = true;
        await song.advance(0.1);
        expect(song.player.state().startBar).toBe(0);
        await song.advance(7.5);
        expect(songRuns(song.runs).at(-1)?.atBar).toBe(8);
    });
});
