import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal, SongState } from './songTypes';

/** The channels that play, stop and follow a patch's song script. */
export const SONG_CHANNELS = {
    SONG_START: 'modular:song:start',
    SONG_STOP: 'modular:song:stop',
    SONG_REATTACH: 'modular:song:reattach',
    SONG_STATE: 'modular:song:state',
    SONG_SHOW: 'modular:song:show',
    SONG_ON_STATE: 'modular:song:on-state',
} as const;

/** Every `patchPath` is the absolute path of the patch file the song pairs with. */
export interface SongIPCHandlers {
    /**
     * Plays `text`, the song script, over the patch at the next bar, or
     * reloads it without a gap while it plays. Resolves to null once it runs.
     */
    [SONG_CHANNELS.SONG_START]: (
        patchPath: string,
        text: string,
    ) => Promise<SongStartRefusal | null>;
    /** Hands the song's slots back to the buffer at the next bar or beat. */
    [SONG_CHANNELS.SONG_STOP]: (
        patchPath: string,
        trigger: QueuedTrigger,
    ) => Promise<void>;
    /** Gives slot `slotName` back to the song, whose cue plays in it at the next bar. */
    [SONG_CHANNELS.SONG_REATTACH]: (
        patchPath: string,
        slotName: string,
    ) => Promise<void>;
    [SONG_CHANNELS.SONG_STATE]: () => Promise<SongState>;
    /**
     * The window shows the song script of the patch, or stops showing it:
     * the language server learns what its cues can name while it shows.
     */
    [SONG_CHANNELS.SONG_SHOW]: (
        patchPath: string,
        shown: boolean,
    ) => Promise<void>;
    /** Sent each time the song's state changes. */
    [SONG_CHANNELS.SONG_ON_STATE]: (state: SongState) => void;
}
