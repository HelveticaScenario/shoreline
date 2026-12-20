import { songPathFor } from '../../shared/song/songPaths';
import {
    songControlSchema,
    type SongControl,
    type SongControlResult,
} from '../../shared/song/songTypes';
import type { ConnectedGuest } from './hostPeers';
import type { HostSong } from './hostSong';
import { normalizeRelativePath } from './hostWorkspaceFs';

const UNAVAILABLE: SongControlResult = {
    refusal: { message: 'This session plays no songs.' },
};

/**
 * Does what a peer asks of the host's song. Play runs the song script as
 * the session's shared doc holds it once that holds the asking peer's
 * edits, and is refused when they do not arrive in time. A MIDI event plays
 * as the host's own controller would.
 */
export async function handleSongControl(
    song: HostSong | null,
    control: SongControl,
): Promise<SongControlResult> {
    if (!song) {
        return UNAVAILABLE;
    }
    if (control.action === 'midi') {
        song.midi(control.event);
        return { refusal: null };
    }
    const path = normalizeRelativePath(control.path);
    switch (control.action) {
        case 'run': {
            const songPath = songPathFor(path);
            if (songPath === null) {
                return {
                    refusal: { message: 'Only a saved patch has a song.' },
                };
            }
            if (
                control.seen !== undefined &&
                !(await song.holds(songPath, control.seen))
            ) {
                return {
                    refusal: {
                        message: `Your latest edits to ${songPath} have not reached the host; play again.`,
                    },
                };
            }
            const text = await song.readText(songPath).catch(() => null);
            if (text === null) {
                return {
                    refusal: { message: `${songPath} could not be read.` },
                };
            }
            return { refusal: await song.start(path, text) };
        }
        case 'stop':
            await song.stop(path, control.trigger);
            return { refusal: null };
        case 'reattach':
            await song.reattach(path, control.slot);
            return { refusal: null };
    }
}

/** Answers a guest's `songControl` requests. */
export function respondSongControl(
    guest: ConnectedGuest,
    control: (control: SongControl) => Promise<SongControlResult>,
): void {
    guest.channels.rpc.respond('songControl', (params) =>
        control(songControlSchema.parse(params)),
    );
}
