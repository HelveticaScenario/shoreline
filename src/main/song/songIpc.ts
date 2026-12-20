import { z } from 'zod';
import type { IPCHandlers, IPC_CHANNELS } from '../../shared/ipcTypes';
import type { SONG_CHANNELS } from '../../shared/song/songIpc';
import { queuedTriggerSchema } from '../../shared/queuedTrigger';
import { songPathFor } from '../../shared/song/songPaths';
import type { SongPlayer } from './songPlayer';

/**
 * Plays, stops and follows a patch's song, the app's own or a session's,
 * and hands it the MIDI events it listens to.
 */
export type SongControls = Pick<
    SongPlayer,
    'start' | 'stop' | 'reattach' | 'state' | 'midi'
>;

type SongChannel = Exclude<keyof typeof SONG_CHANNELS, 'SONG_ON_STATE'>;

export type RegisterSongIPCHandler = <
    T extends SongChannel & keyof typeof IPC_CHANNELS,
>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) => void;

/** A saved patch's absolute path: an untitled buffer has no song. */
const patchPathSchema = z
    .string()
    .min(1)
    .refine((path) => songPathFor(path) !== null, {
        message: 'Only a saved patch has a song',
    });

/** Registers the `SONG_*` handlers, which play the song `controls` gives. */
export function registerSongIpc(
    register: RegisterSongIPCHandler,
    controls: () => SongControls,
): void {
    register('SONG_START', (patchPath, text) =>
        controls().start(
            patchPathSchema.parse(patchPath),
            z.string().parse(text),
        ),
    );
    register('SONG_STOP', (patchPath, trigger) =>
        controls().stop(
            patchPathSchema.parse(patchPath),
            queuedTriggerSchema.parse(trigger),
        ),
    );
    register('SONG_REATTACH', (patchPath, slotName) =>
        controls().reattach(
            patchPathSchema.parse(patchPath),
            z.string().min(1).parse(slotName),
        ),
    );
    register('SONG_STATE', async () => controls().state());
}
