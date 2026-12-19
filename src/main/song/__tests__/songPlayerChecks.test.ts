import { afterAll, describe, expect, test, vi } from 'vitest';
import type { CueValidator } from '../songValidation';
import { closeCompiler, FILE, settle, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

const BUFFER_TEXT = "bass: $saw('c2')\n\nlead: $sine('c4')\n";
const SONG = `
scope('bass');
export async function arrange() {
    await cue('intro', { bars: 4 });
    await cue('drop', { bars: 4 });
}
`;

async function started(
    scenes: Record<string, string>,
    validate?: CueValidator,
) {
    const song = songHarness({
        bar: 4.5,
        file: FILE,
        playing: BUFFER_TEXT,
        scenes,
        validate,
    });
    expect(await song.player.start(FILE, SONG)).toBeNull();
    await settle();
    await song.advance(4.5);
    return song;
}

describe("a song's checks", () => {
    test('show the problems of its cues in its state, with their lines', async () => {
        const validate = vi.fn<CueValidator>(async (source) =>
            source.includes("'g1'")
                ? [{ message: 'It does not run', slot: 'bass' }]
                : [],
        );
        const song = await started(
            { drop: "bass: $saw('g1')", intro: "bass: $saw('a1')" },
            validate,
        );
        await vi.waitFor(() =>
            expect(song.player.state().problems).toEqual([
                { line: 5, message: 'bass: It does not run', ref: 'drop' },
            ]),
        );
        expect(song.states.at(-1)?.problems).toHaveLength(1);
    });

    test('play a scene tagged after the song started, once its history changes', async () => {
        const scenes: Record<string, string> = { intro: "bass: $saw('a1')" };
        const song = await started(scenes);
        scenes.drop = "bass: $saw('g1')";
        song.player.recheck(FILE);
        await song.advance(7.2);
        await song.advance(8.2);
        const runs = song.runs.filter((run) => run.song);
        expect(runs.at(-1)).toMatchObject({ atBar: 9, song: { cue: 1 } });
        expect(runs.at(-1)?.source).toContain("$saw('g1')");
    });

    test('detach the slots another run changed, and only those the song plays', async () => {
        const song = await started({
            drop: "bass: $saw('g1')",
            intro: "bass: $saw('a1')",
        });
        song.player.detach(FILE, ['lead', 'bass']);
        expect(song.player.state()).toMatchObject({
            detached: ['bass'],
            owned: ['bass'],
        });
        song.player.detach('/ws/other.sl', ['bass']);
        expect(song.player.state().detached).toEqual(['bass']);
    });

    test('own the slots a scene tagged after Play changes, without scope()', async () => {
        const scenes: Record<string, string> = {
            intro: "bass: $saw('a1')\n\nlead: $sine('c4')\n",
        };
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes,
        });
        await song.player.start(FILE, SONG.replace("scope('bass');\n", ''));
        await settle();
        await song.advance(4.5);
        expect(song.player.state().owned).toEqual(['bass']);
        scenes.drop = "bass: $saw('a1')\n\nlead: $sine('g5')\n";
        song.player.recheck(FILE);
        await settle();
        expect(song.player.state().owned).toEqual(['bass', 'lead']);
        await song.advance(7.2);
        await song.advance(8.2);
        const runs = song.runs.filter((run) => run.song);
        expect(runs.at(-1)?.source).toBe(
            "bass: $saw('a1')\n\nlead: $sine('g5')\n",
        );
    });

    test('play the scene a tag moved to, once its history changes', async () => {
        const scenes: Record<string, string> = {
            drop: "bass: $saw('g1')",
            intro: "bass: $saw('a1')",
        };
        const song = await started(scenes);
        scenes.drop = "bass: $saw('f1')";
        song.player.recheck(FILE);
        await song.advance(7.2);
        await song.advance(8.2);
        const runs = song.runs.filter((run) => run.song);
        expect(runs.at(-1)?.source).toContain("$saw('f1')");
    });

    test('play the parts of a map cue that resolve, holding the one that does not', async () => {
        const song = songHarness({
            bar: 4.5,
            file: FILE,
            playing: BUFFER_TEXT,
            scenes: { drop: "bass: $saw('g1')\n\nlead: $sine('e5')\n" },
        });
        await song.player.start(
            FILE,
            `
scope('bass', 'lead');
export async function arrange() {
    await cue({ bass: 'drop', lead: 'intor' }, { bars: 4 });
}
`,
        );
        await settle();
        await song.advance(4.5);
        await song.advance(5.1);
        expect(song.runs.filter((run) => run.song).at(-1)?.source).toBe(
            "bass: $saw('g1')\n\nlead: $sine('c4')\n",
        );
        expect(song.player.state().cue?.error).toBe(
            'No scene or history node is named intor',
        );
    });

    test('follow its patch when the app moves it', async () => {
        const song = await started({
            drop: "bass: $saw('g1')",
            intro: "bass: $saw('a1')",
        });
        song.player.moved('/ws', '/music');
        expect(song.player.state().patchPath).toBe('/music/acid.sl');
        song.player.moved('/elsewhere/x.sl', '/ws/y.sl');
        expect(song.player.patchPath).toBe('/music/acid.sl');
    });
});
