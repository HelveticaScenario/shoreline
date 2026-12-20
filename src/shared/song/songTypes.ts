import { z } from 'zod';
import { HISTORY_NAME_MAX } from '../historyTypes';
import { queuedTriggerSchema } from '../queuedTrigger';
import { songMidiBindingsSchema, songMidiEventSchema } from './songMidi';

/**
 * Marks a run as the song's: cue `cue` of song run `runId`, or, without a
 * cue, the run that hands the song's slots back to the buffer. The editor
 * shows no run of it, and history records none of its cues.
 */
export const songMarkSchema = z.object({
    runId: z.number().int().nonnegative(),
    cue: z.number().int().nonnegative().optional(),
});

export type SongMark = z.infer<typeof songMarkSchema>;

/** Something that keeps a cue of the song from playing as written. */
export const songProblemSchema = z.object({
    /** The scene or node the cue names, as written. */
    ref: z.string(),
    /** The 1-based line of the song script the cue is on. */
    line: z.number().int().positive(),
    message: z.string(),
});

export type SongProblem = z.infer<typeof songProblemSchema>;

/** The cue that plays, in song bars from the bar the song started on. */
export const songCueSchema = z.object({
    /** The scene or node it plays, or its slots and theirs for a map. */
    label: z.string().max(4 * HISTORY_NAME_MAX),
    line: z.number().int().positive(),
    at: z.number(),
    /**
     * How long it plays; null for a scene `queue` launched without `bars`,
     * which plays until the arrangement's next cue.
     */
    bars: z.number().positive().nullable(),
    /** Why its run was refused; its slots hold what played before it. */
    error: z.string().optional(),
});

export type SongCue = z.infer<typeof songCueSchema>;

/** Why a song did not start or reload, or why it stopped: at `line` of the script when one is at fault. */
export const songRefusalSchema = z.object({
    message: z.string(),
    line: z.number().int().positive().optional(),
});

/** Why a song did not start or reload; a reload leaves the old run playing. */
export type SongStartRefusal = z.infer<typeof songRefusalSchema>;

/**
 * `playing` runs the arrangement; `ended` once `arrange()` returned, the
 * last cue playing on, launches still playing and the song keeping its
 * slots until Stop; `error` once the script threw, its last cue playing on.
 */
export const songStatusSchema = z.enum([
    'stopped',
    'playing',
    'ended',
    'error',
]);

export const songStateSchema = z.object({
    status: songStatusSchema,
    /** The patch file the song plays; null while stopped. */
    patchPath: z.string().nullable(),
    /** The engine bar song bar 0 is, once known. */
    startBar: z.number().nullable(),
    cue: songCueSchema.nullable(),
    /** The slots the song owns, by name; `detached` are those a run took back. */
    owned: z.array(z.string()),
    detached: z.array(z.string()),
    problems: z.array(songProblemSchema),
    error: songRefusalSchema.nullable(),
    /**
     * The notes and controllers the song's handlers listen to, which every
     * peer's MIDI inputs pass on to it; none once it stopped or failed.
     */
    midi: songMidiBindingsSchema,
});

export type SongState = z.infer<typeof songStateSchema>;

/**
 * The session peer id a song's claims and runs go by. The host runs the
 * song; the claims UI names it Song.
 */
export const SONG_PEER_ID = 'shoreline:song';

/**
 * What a peer asks of the host's song: play or reload it, stop it,
 * re-attach a slot, or hear a MIDI event of the song's bindings, stamped
 * with the session bar.
 */
export const songControlSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('run'),
        path: z.string().min(1).max(1024),
        /**
         * The Yjs state vector, base64, of the song script as the asking
         * peer holds it: the host plays it once its doc holds that much.
         */
        seen: z
            .string()
            .max(64 * 1024)
            .optional(),
    }),
    z.object({
        action: z.literal('stop'),
        path: z.string().min(1).max(1024),
        trigger: queuedTriggerSchema,
    }),
    z.object({
        action: z.literal('reattach'),
        path: z.string().min(1).max(1024),
        slot: z
            .string()
            .min(1)
            .max(4 * HISTORY_NAME_MAX),
    }),
    z.object({ action: z.literal('midi'), event: songMidiEventSchema }),
]);

export type SongControl = z.infer<typeof songControlSchema>;

/** The host's answer to a `SongControl`: why a run was refused, else null. */
export const songControlResultSchema = z.object({
    refusal: songRefusalSchema.nullable(),
});

export type SongControlResult = z.infer<typeof songControlResultSchema>;

export const STOPPED_SONG: SongState = {
    cue: null,
    detached: [],
    error: null,
    midi: [],
    owned: [],
    patchPath: null,
    problems: [],
    startBar: null,
    status: 'stopped',
};
