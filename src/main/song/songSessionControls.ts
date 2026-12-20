import { songLines } from '../../shared/song/songLines';
import type { SongMidiEvent } from '../../shared/song/songMidi';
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

/** How often a controller that keeps turning sends its latest value to the host. */
export const CC_FORWARD_MS = 20;

/**
 * Sends MIDI events to the host as `send` gets them, but a controller's
 * changes at most once per `CC_FORWARD_MS`: the first at once, then the
 * latest of those that came meanwhile, so a turned knob neither floods the
 * session nor loses where it stopped. A note sends every change waiting
 * before it, so the host hears them in the order they came.
 */
function midiForwarder(send: (event: SongMidiEvent) => void) {
    /** Per controller sending lately: the change waiting to go, if any. */
    const recent = new Map<string, { waiting: SongMidiEvent | null }>();
    const settle = (key: string) => {
        const entry = recent.get(key);
        if (entry?.waiting) {
            send(entry.waiting);
            entry.waiting = null;
            setTimeout(() => settle(key), CC_FORWARD_MS);
        } else {
            recent.delete(key);
        }
    };
    return (event: SongMidiEvent) => {
        if (event.kind !== 'change') {
            for (const entry of recent.values()) {
                if (entry.waiting) {
                    send(entry.waiting);
                    entry.waiting = null;
                }
            }
            send(event);
            return;
        }
        const key = JSON.stringify([event.device, event.channel, event.number]);
        const entry = recent.get(key);
        if (entry) {
            entry.waiting = event;
            return;
        }
        recent.set(key, { waiting: null });
        send(event);
        setTimeout(() => settle(key), CC_FORWARD_MS);
    };
}

const OUTSIDE: SongStartRefusal = {
    message: "This patch is not in the session's workspace.",
};

/**
 * The host's song as this app plays and follows it in a session: requests
 * and MIDI events go to the host, which runs every peer's song, and the
 * state is the one it shares, with its patch path made this app's. Null
 * outside a session.
 */
export function sessionSongControls(
    deps: SessionSongDeps,
): () => SongControls | null {
    const { relPath, session } = deps;
    /** Asks the host for `control` of the song of `patchPath`; refused outside the workspace. */
    const ask = async (
        patchPath: string,
        control: (path: string) => SongControl,
    ): Promise<SongStartRefusal | null> => {
        const path = relPath(patchPath);
        return path === null
            ? OUTSIDE
            : (await session.songControl(control(path))).refusal;
    };
    const controls: SongControls = {
        hold: (patchPath, trigger) =>
            ask(patchPath, (path) => ({ action: 'hold', path, trigger })),
        midi: midiForwarder((event) => {
            session.songControl({ action: 'midi', event }).catch(() => {});
        }),
        reattach: async (patchPath, slot) => {
            const path = relPath(patchPath);
            if (path !== null) {
                await session.songControl({ action: 'reattach', path, slot });
            }
        },
        resume: (patchPath, trigger) =>
            ask(patchPath, (path) => ({ action: 'resume', path, trigger })),
        // The host plays the script as its doc holds it, finding the line
        // there by the cue lines of this app's text.
        seek: (patchPath, text, line) =>
            ask(patchPath, (path) => ({
                action: 'seek',
                line,
                lines: songLines(text),
                path,
            })),
        start: (patchPath) =>
            ask(patchPath, (path) => ({ action: 'run', path })),
        state: () => {
            const song = session.getSnapshot().song ?? STOPPED_SONG;
            const patchPath =
                song.patchPath === null ? null : deps.filePath(song.patchPath);
            return patchPath === null && song.patchPath !== null
                ? STOPPED_SONG
                : { ...song, patchPath };
        },
        step: (patchPath, trigger) =>
            ask(patchPath, (path) => ({ action: 'step', path, trigger })),
        stop: async (patchPath, trigger) => {
            const path = relPath(patchPath);
            if (path !== null) {
                await session.songControl({ action: 'stop', path, trigger });
            }
        },
    };
    return () => (session.isConnected() ? controls : null);
}
