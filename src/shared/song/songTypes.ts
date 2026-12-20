import { z } from 'zod';
import { HISTORY_NAME_MAX } from '../historyTypes';
import { queuedTriggerSchema } from '../queuedTrigger';
import { songLinesSchema } from './songLines';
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

/** The cue or launch that plays. */
export const songCueSchema = z.object({
    /** The scene or node it plays, or its slots and theirs for a map. */
    label: z.string().max(4 * HISTORY_NAME_MAX),
    line: z.number().int().positive(),
    /**
     * Where it starts: in arrangement bars for a cue of the arrangement, in
     * song bars from the bar the song started on for a launch.
     */
    at: z.number(),
    /** Whether `queue` launched it. */
    launch: z.boolean(),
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

/**
 * From song bar `song` the arrangement stands at arrangement bar
 * `arranged` and moves at `rate` arrangement bars a song bar; standing
 * still, it holds the cue playing just `'before'` its bar, or the one
 * playing `'at'` it.
 */
export const songBreakpointSchema = z.object({
    song: z.number(),
    arranged: z.number(),
    rate: z.union([z.literal(0), z.literal(1)]),
    holds: z.enum(['before', 'at']).optional(),
});

export const songStateSchema = z.object({
    status: songStatusSchema,
    /** The patch file the song plays; null while stopped. */
    patchPath: z.string().nullable(),
    /** The engine bar song bar 0 is, once known. */
    startBar: z.number().nullable(),
    /** The song's run: a reload or Run from Cursor starts another. */
    runId: z.number().int().nonnegative().nullable(),
    /**
     * The `cue(`/`queue(` lines of the script as the run read it, which
     * every line this state names is one of, so a peer finds them in its
     * text after edits; none while stopped.
     */
    lines: songLinesSchema,
    cue: songCueSchema.nullable(),
    /** What plays next: the item that waits in the engine, or the next the song decided. */
    next: songCueSchema.nullable(),
    /**
     * How song bars map to the arrangement's around the song's position:
     * the breakpoint in force, or its first before any is, and the one
     * after it; null while stopped.
     */
    time: z
        .object({
            now: songBreakpointSchema,
            next: songBreakpointSchema.nullable(),
        })
        .nullable(),
    /** Whether the arrangement stands still: Hold or Step holds it. */
    held: z.boolean(),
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
 * re-attach a slot, hear a MIDI event of the song's bindings, stamped with
 * the session bar, or step through it.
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
    /** Holds the arrangement, resumes it or steps to its next cue on `trigger`. */
    z.object({
        action: z.enum(['hold', 'resume', 'step']),
        path: z.string().min(1).max(1024),
        trigger: queuedTriggerSchema,
    }),
    /**
     * Plays the song script from its cue on `line`, as `run` plays it once
     * the host's doc holds `seen`. `lines` are the asking peer's cue lines
     * (`songLines`), which find `line` in the host's text.
     */
    z.object({
        action: z.literal('seek'),
        path: z.string().min(1).max(1024),
        line: z.number().int().positive(),
        lines: songLinesSchema,
        seen: z
            .string()
            .max(64 * 1024)
            .optional(),
    }),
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
    held: false,
    lines: [],
    midi: [],
    next: null,
    owned: [],
    patchPath: null,
    problems: [],
    runId: null,
    startBar: null,
    status: 'stopped',
    time: null,
};
