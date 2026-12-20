import { useEffect } from 'react';
import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal, SongState } from '../../shared/song/songTypes';
import electronAPI from '../electronAPI';
import { contextKeys } from '../keybindings/contextKey';
import { getErrorMessage } from '../utils/errorUtils';
import {
    HOLD_SONG_COMMAND,
    RESUME_SONG_COMMAND,
    STEP_SONG_COMMAND,
    triggerOfArgs,
    useSongCommands,
} from './songCommands';
import { holding } from './songProgress';
import { setSongRefusal } from './songRefusal';

/**
 * Asks Main for a control of `patchPath`'s song, recording why it was
 * refused or failed, as `failure` says, or that it was not.
 */
async function control(
    patchPath: string,
    ask: () => Promise<SongStartRefusal | null>,
    failure: string,
): Promise<void> {
    try {
        setSongRefusal(patchPath, await ask());
    } catch (error) {
        setSongRefusal(patchPath, {
            message: getErrorMessage(error, failure),
        });
    }
}

/** Stands the arrangement of `patchPath`'s song still from `trigger`. */
export const holdSong = (patchPath: string, trigger: QueuedTrigger) =>
    control(
        patchPath,
        () => electronAPI.song.hold(patchPath, trigger),
        "Couldn't hold the song",
    );

/** Carries the arrangement of `patchPath`'s song on from `trigger`. */
export const resumeSong = (patchPath: string, trigger: QueuedTrigger) =>
    control(
        patchPath,
        () => electronAPI.song.resume(patchPath, trigger),
        "Couldn't resume the song",
    );

/** Steps `patchPath`'s song to its next cue at `trigger`. */
export const stepSong = (patchPath: string, trigger: QueuedTrigger) =>
    control(
        patchPath,
        () => electronAPI.song.step(patchPath, trigger),
        "Couldn't step the song",
    );

/**
 * Hold, Resume and Step of the song that plays, wherever the focus is, and
 * the `songPlaying` and `songHeld` context keys that pick which of Hold and
 * Resume a key runs, `songHeld` naming where the song is headed (`holding`).
 * A command's `{ trigger }` args name when it applies.
 */
export function useSongDebugCommands(state: SongState): void {
    const playing = state.status !== 'stopped';
    const held = holding(state);
    useEffect(() => {
        contextKeys.setMany({ songHeld: held, songPlaying: playing });
        return () =>
            contextKeys.setMany({ songHeld: false, songPlaying: false });
    }, [held, playing]);
    const withSong = (act: (patchPath: string) => void) => {
        if (state.patchPath !== null && playing) {
            act(state.patchPath);
        }
    };
    useSongCommands({
        [HOLD_SONG_COMMAND]: (args) =>
            withSong((path) => void holdSong(path, triggerOfArgs(args))),
        [RESUME_SONG_COMMAND]: (args) =>
            withSong((path) => void resumeSong(path, triggerOfArgs(args))),
        [STEP_SONG_COMMAND]: (args) =>
            withSong((path) => void stepSong(path, triggerOfArgs(args))),
    });
}
