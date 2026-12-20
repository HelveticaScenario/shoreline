import { useEffect, useEffectEvent } from 'react';
import type { QueuedTrigger } from '@modular/core';
import { queuedTriggerSchema } from '../../shared/queuedTrigger';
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
export const HOLD_SONG_COMMAND = 'shoreline.holdSong';
export const RESUME_SONG_COMMAND = 'shoreline.resumeSong';
export const STEP_SONG_COMMAND = 'shoreline.stepSong';
export const RUN_SONG_FROM_CURSOR_COMMAND = 'shoreline.runSongFromCursor';
export const PREVIEW_SONG_CUE_COMMAND = 'shoreline.previewSongCue';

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

/** A command that steps through the song, as the palette and the Docs panel list it. */
export interface SongDebugCommand {
    id: string;
    label: string;
    /** What it does, for the Docs panel. */
    description: string;
}

/** The commands that hold, step and start the song from a cue, and preview one. */
export const SONG_DEBUG_COMMANDS = [
    {
        description:
            'From the next bar the arrangement stands still and the cue that plays loops on; MIDI launches still play. With Shift, from the next beat. Pressed again before then, it takes the hold back.',
        id: HOLD_SONG_COMMAND,
        label: 'Hold Song',
    },
    {
        description:
            'The arrangement carries on from where it stood at the next bar, the held cue finishing its bars. With Shift, at the next beat.',
        id: RESUME_SONG_COMMAND,
        label: 'Resume Song',
    },
    {
        description:
            'The cue after the one that plays starts at the next bar, and the song holds on it. Press again to move on cue by cue. With Shift, at the next beat.',
        id: STEP_SONG_COMMAND,
        label: 'Step Song',
    },
    {
        description:
            "Plays the script as it is now from the cue on the cursor's line, at the next bar, starting the song if it is stopped. A held song lands held.",
        id: RUN_SONG_FROM_CURSOR_COMMAND,
        label: 'Run Song from Cursor',
    },
    {
        description:
            "Shows the patch the cue on the cursor's line would play, read-only in the patch pane against what plays; Esc returns. Nothing sounds.",
        id: PREVIEW_SONG_CUE_COMMAND,
        label: 'Preview Cue at Cursor',
    },
] as const satisfies readonly SongDebugCommand[];

type SongDebugCommandId = (typeof SONG_DEBUG_COMMANDS)[number]['id'];

type SongCommandId =
    | typeof OPEN_SONG_COMMAND
    | typeof RUN_SONG_COMMAND
    | typeof SAVE_SONG_COMMAND
    | typeof STOP_SONG_COMMAND
    | SongDebugCommandId;

/** The song's commands, by id, as the palette lists them. */
const SONG_COMMANDS: Record<SongCommandId, string> = {
    [OPEN_SONG_COMMAND]: 'Open Song Script',
    [RUN_SONG_COMMAND]: 'Play or Reload Song',
    [SAVE_SONG_COMMAND]: 'Save Song Script',
    [STOP_SONG_COMMAND]: 'Stop Song',
    ...(Object.fromEntries(
        SONG_DEBUG_COMMANDS.map(({ id, label }) => [id, label]),
    ) as Record<SongDebugCommandId, string>),
};

/**
 * The trigger a command's `args` names, as a keybinding's
 * `{ "trigger": "NextBeat" }`; the next bar without one.
 */
export function triggerOfArgs(args: unknown): QueuedTrigger {
    const parsed = queuedTriggerSchema.safeParse(
        typeof args === 'object' && args !== null
            ? (args as { trigger?: unknown }).trigger
            : undefined,
    );
    return parsed.success ? parsed.data : 'NextBar';
}

/**
 * Registers a command for each of `handlers` while the caller is mounted;
 * each runs the caller's latest handler with the command's args.
 */
export function useSongCommands(
    handlers: Partial<Record<SongCommandId, (args?: unknown) => void>>,
): void {
    const run = useEffectEvent((id: SongCommandId, args: unknown) =>
        handlers[id]?.(args),
    );
    const ids = Object.keys(handlers).sort().join(' ');
    useEffect(() => {
        const registered = ids.split(' ') as SongCommandId[];
        for (const id of registered) {
            const metadata: CommandMetadata = {
                category: 'Song',
                label: SONG_COMMANDS[id],
            };
            registerCommand(id, (args) => run(id, args), metadata);
        }
        return () => {
            registered.forEach(unregisterCommand);
        };
    }, [ids]);
}
