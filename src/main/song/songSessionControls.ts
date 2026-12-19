import {
    STOPPED_SONG,
    type SongControl,
    type SongStartRefusal,
    type SongState,
} from '../../shared/song/songTypes';
import type { SongControls } from './songIpc';

export interface SessionSongDeps {
    session: {
        isConnected(): boolean;
        getSnapshot(): { song?: SongState };
        songControl(
            control: SongControl,
        ): Promise<{ refusal: SongStartRefusal | null }>;
    };
    /** `filePath` in the session workspace, or null outside it. */
    relPath: (filePath: string) => string | null;
    /** The file at `relPath` in the session workspace, or null when there is none. */
    filePath: (relPath: string) => string | null;
}

const OUTSIDE: SongStartRefusal = {
    message: "This patch is not in the session's workspace.",
};

/**
 * The host's song as this app plays and follows it in a session: requests
 * go to the host, which runs every peer's song, and the state is the one it
 * shares, with its patch path made this app's. Null outside a session.
 */
export function sessionSongControls(
    deps: SessionSongDeps,
): () => SongControls | null {
    const { relPath, session } = deps;
    const controls: SongControls = {
        reattach: async (patchPath, slot) => {
            const path = relPath(patchPath);
            if (path !== null) {
                await session.songControl({ action: 'reattach', path, slot });
            }
        },
        start: async (patchPath) => {
            const path = relPath(patchPath);
            return path === null
                ? OUTSIDE
                : (await session.songControl({ action: 'run', path })).refusal;
        },
        state: () => {
            const song = session.getSnapshot().song ?? STOPPED_SONG;
            const patchPath =
                song.patchPath === null ? null : deps.filePath(song.patchPath);
            return patchPath === null && song.patchPath !== null
                ? STOPPED_SONG
                : { ...song, patchPath };
        },
        stop: async (patchPath, trigger) => {
            const path = relPath(patchPath);
            if (path !== null) {
                await session.songControl({ action: 'stop', path, trigger });
            }
        },
    };
    return () => (session.isConnected() ? controls : null);
}
