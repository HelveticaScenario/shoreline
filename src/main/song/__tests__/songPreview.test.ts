import { describe, expect, test } from 'vitest';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import { previewCue, type SongPreviewDeps } from '../songPreview';

const FILE = '/ws/acid.sl';

const patch = (bass: string, lead: string) =>
    `bass: $saw('${bass}')\n\nlead: $sine('${lead}')\n`;

const PLAYING = patch('c2', 'c4');
const SCENES: Record<string, string> = {
    drop: patch('g1', 'e4'),
    intro: patch('a1', 'g4'),
};

const SCRIPT = `
export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue({ bass: 'drop' }, { bars: 4 });
}
`;

function deps(state: SongState = STOPPED_SONG) {
    const asked: string[] = [];
    const preview: SongPreviewDeps = {
        nodeText: async (patchPath, name) => {
            asked.push(`${patchPath}:${name}`);
            return SCENES[name] ?? null;
        },
        playing: async () => PLAYING,
        state: () => state,
    };
    return { asked, preview };
}

const playingSong = (owned: string[], detached: string[] = []): SongState => ({
    ...STOPPED_SONG,
    detached,
    owned,
    patchPath: FILE,
    status: 'playing',
});

describe('a cue preview', () => {
    test("composes over what plays in the song's attached slots while it plays the patch", async () => {
        const { preview } = deps(playingSong(['bass', 'lead'], ['lead']));
        expect(await previewCue(preview, FILE, 'drop', SCRIPT)).toEqual({
            against: PLAYING,
            failures: [],
            text: patch('g1', 'c4'),
        });
    });

    test('composes in the slots the script owns while no song plays the patch', async () => {
        const { asked, preview } = deps();
        expect(await previewCue(preview, FILE, 'intro', SCRIPT)).toEqual({
            against: PLAYING,
            failures: [],
            text: patch('a1', 'g4'),
        });
        expect(asked).toEqual([`${FILE}:intro`, `${FILE}:drop`]);
        const scoped = `scope('lead');\n${SCRIPT}`;
        expect((await previewCue(preview, FILE, 'intro', scoped)).text).toBe(
            patch('c2', 'g4'),
        );
    });

    test("of another patch's song uses the script's slots", async () => {
        const { preview } = deps({ ...playingSong(['lead']), patchPath: '/x' });
        expect((await previewCue(preview, FILE, 'drop', SCRIPT)).text).toBe(
            patch('g1', 'e4'),
        );
    });

    test('lists the parts that would hold, playing the rest', async () => {
        const { preview } = deps(playingSong(['bass', 'lead']));
        expect(
            await previewCue(
                preview,
                FILE,
                { bass: 'gone', lead: 'intro' },
                SCRIPT,
            ),
        ).toEqual({
            against: PLAYING,
            failures: [
                {
                    error: 'No scene or history node is named gone',
                    ref: 'gone',
                },
            ],
            text: patch('c2', 'g4'),
        });
        expect(await previewCue(preview, FILE, 'gone', SCRIPT)).toEqual({
            against: PLAYING,
            failures: [
                {
                    error: 'No scene or history node is named gone',
                    ref: 'gone',
                },
            ],
            text: PLAYING,
        });
    });

    test('treats a history that cannot be read as missing the node', async () => {
        const { preview } = deps(playingSong(['bass']));
        preview.nodeText = async () => {
            throw new Error('gone');
        };
        expect(
            (await previewCue(preview, FILE, 'intro', SCRIPT)).failures,
        ).toHaveLength(1);
    });
});
