import type { QueuedTrigger } from '@modular/core';
import type { CueRef } from '../../song/protocol';
import type { SongStartRefusal, SongState } from './songTypes';

/** What a cue would play, against what plays: nothing runs. */
export interface SongCuePreview {
    /** The patch the cue composes. */
    text: string;
    /** What plays of the patch, the cue composed over. */
    against: string;
    /** The parts of the cue that would hold what plays, each with the scene or node it names. */
    failures: { ref: string; error: string }[];
}

/** The channels that play, stop and follow a patch's song script. */
export const SONG_CHANNELS = {
    SONG_START: 'modular:song:start',
    SONG_STOP: 'modular:song:stop',
    SONG_REATTACH: 'modular:song:reattach',
    SONG_HOLD: 'modular:song:hold',
    SONG_RESUME: 'modular:song:resume',
    SONG_STEP: 'modular:song:step',
    SONG_SEEK: 'modular:song:seek',
    SONG_PREVIEW: 'modular:song:preview',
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
    /**
     * From the next bar, or beat with `NextBeat`, the arrangement stands
     * still, the cue that plays then playing on. Resolves to why a
     * session's host could not, else null.
     */
    [SONG_CHANNELS.SONG_HOLD]: (
        patchPath: string,
        trigger: QueuedTrigger,
    ) => Promise<SongStartRefusal | null>;
    /** The arrangement carries on from where it stood, at the next bar or beat; resolves as Hold does. */
    [SONG_CHANNELS.SONG_RESUME]: (
        patchPath: string,
        trigger: QueuedTrigger,
    ) => Promise<SongStartRefusal | null>;
    /**
     * The cue after the one that plays starts at the next bar or beat, and
     * the arrangement holds on it. Resolves to why it cannot, else null.
     */
    [SONG_CHANNELS.SONG_STEP]: (
        patchPath: string,
        trigger: QueuedTrigger,
    ) => Promise<SongStartRefusal | null>;
    /**
     * Plays `text` from its cue on 1-based `line` at the next bar, starting
     * the song when it is stopped. Resolves to why it cannot, the run
     * before playing on, else null.
     */
    [SONG_CHANNELS.SONG_SEEK]: (
        patchPath: string,
        text: string,
        line: number,
    ) => Promise<SongStartRefusal | null>;
    /** What cue `ref` would play over the patch, `text` being the song script. */
    [SONG_CHANNELS.SONG_PREVIEW]: (
        patchPath: string,
        ref: CueRef,
        text: string,
    ) => Promise<SongCuePreview>;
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
