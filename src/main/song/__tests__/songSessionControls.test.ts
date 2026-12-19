import { describe, expect, it, vi } from 'vitest';
import {
    STOPPED_SONG,
    type SongControl,
    type SongState,
} from '../../../shared/song/songTypes';
import { sessionSongControls } from '../songSessionControls';

const ROOT = '/ws';
const relPath = (filePath: string) =>
    filePath.startsWith(`${ROOT}/`) ? filePath.slice(ROOT.length + 1) : null;

function controlsIn(options: { connected: boolean; song?: SongState }) {
    const songControl = vi.fn(async (_control: SongControl) => ({
        refusal: null,
    }));
    const controls = sessionSongControls({
        filePath: (rel) => `${ROOT}/${rel}`,
        relPath,
        session: {
            getSnapshot: () => ({ song: options.song }),
            isConnected: () => options.connected,
            songControl,
        },
    });
    return { controls, songControl };
}

describe("a session's song as this app plays it", () => {
    it('is none outside a session', () => {
        expect(controlsIn({ connected: false }).controls()).toBeNull();
    });

    it('asks the host for each control by workspace path', async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        const song = controls()!;
        expect(await song.start(`${ROOT}/acid.sl`, 'ignored')).toBeNull();
        await song.stop(`${ROOT}/acid.sl`, 'NextBeat');
        await song.reattach(`${ROOT}/acid.sl`, 'bass');
        expect(songControl.mock.calls.map(([control]) => control)).toEqual([
            { action: 'run', path: 'acid.sl' },
            { action: 'stop', path: 'acid.sl', trigger: 'NextBeat' },
            { action: 'reattach', path: 'acid.sl', slot: 'bass' },
        ]);
    });

    it('refuses a patch outside the workspace without asking', async () => {
        const { controls, songControl } = controlsIn({ connected: true });
        expect(await controls()!.start('/elsewhere/acid.sl', '')).toEqual({
            message: "This patch is not in the session's workspace.",
        });
        expect(songControl).not.toHaveBeenCalled();
    });

    it("shows the host's state with this app's path for its patch", () => {
        const playing: SongState = {
            ...STOPPED_SONG,
            owned: ['bass'],
            patchPath: 'acid.sl',
            status: 'playing',
        };
        expect(
            controlsIn({ connected: true, song: playing }).controls()!.state(),
        ).toEqual({ ...playing, patchPath: `${ROOT}/acid.sl` });
        expect(controlsIn({ connected: true }).controls()!.state()).toEqual(
            STOPPED_SONG,
        );
    });
});
