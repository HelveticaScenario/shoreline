import { useEffect, useEffectEvent } from 'react';
import type { HistoryTarget } from '../history/useHistory';
import {
    registerCommand,
    unregisterCommand,
    type CommandMetadata,
} from '../keybindings/commands';
import { songPathFor } from '../../shared/song/songPaths';

export const OPEN_SONG_COMMAND = 'shoreline.openSong';
export const RUN_SONG_COMMAND = 'shoreline.runSong';
export const STOP_SONG_COMMAND = 'shoreline.stopSong';
export const SAVE_SONG_COMMAND = 'shoreline.saveSong';

/** The patch whose song the Song button opens, or why it has none. */
export type SongTarget =
    | { patchPath: string; songPath: string }
    | { patchPath: null; reason: string };

/**
 * Whose song the active buffer opens. A song plays its patch's History
 * scenes, so only a saved patch in the workspace folder has one.
 */
export function songTargetOf(target: HistoryTarget): SongTarget {
    switch (target.kind) {
        case 'none':
            return {
                patchPath: null,
                reason: 'Open a patch to give it a song',
            };
        case 'untitled':
            return {
                patchPath: null,
                reason: 'Save this patch first to give it a song',
            };
        case 'outside':
            return {
                patchPath: null,
                reason: 'Only patches in the workspace folder have a song',
            };
        case 'file': {
            const songPath = songPathFor(target.filePath);
            return songPath === null
                ? { patchPath: null, reason: 'Only a patch has a song' }
                : { patchPath: target.filePath, songPath };
        }
    }
}

/** The song's commands, by id, as the palette lists them. */
const SONG_COMMANDS = {
    [OPEN_SONG_COMMAND]: 'Open Song Script',
    [RUN_SONG_COMMAND]: 'Play or Reload Song',
    [SAVE_SONG_COMMAND]: 'Save Song Script',
    [STOP_SONG_COMMAND]: 'Stop Song',
} as const;

type SongCommandId = keyof typeof SONG_COMMANDS;

/**
 * Registers a command for each of `handlers` while the caller is mounted;
 * each runs the caller's latest handler.
 */
export function useSongCommands(
    handlers: Partial<Record<SongCommandId, () => void>>,
): void {
    const run = useEffectEvent((id: SongCommandId) => handlers[id]?.());
    const ids = Object.keys(handlers).sort().join(' ');
    useEffect(() => {
        const registered = ids.split(' ') as SongCommandId[];
        for (const id of registered) {
            const metadata: CommandMetadata = {
                category: 'Song',
                label: SONG_COMMANDS[id],
            };
            registerCommand(id, () => run(id), metadata);
        }
        return () => {
            registered.forEach(unregisterCommand);
        };
    }, [ids]);
}
