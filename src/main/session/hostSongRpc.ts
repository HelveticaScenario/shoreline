import { alignLines, songLines } from '../../shared/song/songLines';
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
 * Does what a peer asks of the host's song. Play and Run from Cursor run
 * the song script as the session's shared doc holds it once that holds the
 * asking peer's edits, and are refused when they do not arrive in time;
 * Run from Cursor finds its line there by the peer's cue lines. A
 * MIDI event plays as the host's own controller would.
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
        case 'run':
        case 'seek': {
            const text = await sharedText(song, path, control.seen);
            if (typeof text !== 'string') {
                return text;
            }
            if (control.action === 'run') {
                return { refusal: await song.start(path, text) };
            }
            const line = hostLine(control, text);
            return typeof line === 'number'
                ? { refusal: await song.stepping.seek(path, text, line) }
                : line;
        }
        case 'stop':
            await song.stop(path, control.trigger);
            return { refusal: null };
        case 'reattach':
            await song.reattach(path, control.slot);
            return { refusal: null };
        case 'hold':
        case 'resume':
        case 'step':
            return {
                refusal: await song.stepping[control.action](
                    path,
                    control.trigger,
                ),
            };
    }
}

/**
 * The line of `text`, the host's song script, that a peer's Run from Cursor
 * names, found by the cue lines it sent: other peers' edits the asking peer
 * has not seen may move it. Refused when its cue line changed meanwhile.
 */
function hostLine(
    { line, lines }: Extract<SongControl, { action: 'seek' }>,
    text: string,
): number | SongControlResult {
    if (!lines.some((cue) => cue.line === line)) {
        return {
            refusal: {
                message: `The song never plays a cue or queue on line ${line}.`,
            },
        };
    }
    return (
        alignLines(lines, songLines(text)).get(line) ?? {
            refusal: {
                message: `Line ${line} changed on the host meanwhile; Run from Cursor again.`,
            },
        }
    );
}

/**
 * The song script of patch `path` as the session's shared doc holds it
 * once that holds `seen`, the asking peer's edits, or why it cannot be had.
 */
async function sharedText(
    song: HostSong,
    path: string,
    seen: string | undefined,
): Promise<string | SongControlResult> {
    const songPath = songPathFor(path);
    if (songPath === null) {
        return { refusal: { message: 'Only a saved patch has a song.' } };
    }
    if (seen !== undefined && !(await song.holds(songPath, seen))) {
        return {
            refusal: {
                message: `Your latest edits to ${songPath} have not reached the host; play again.`,
            },
        };
    }
    const text = await song.readText(songPath).catch(() => null);
    return text ?? { refusal: { message: `${songPath} could not be read.` } };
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
