import type { PianorollPattern } from '@modular/core';
import type { GrooveTemplate } from './grooveTiming';

/** Options accepted by `.pianoroll()`. */
export interface PianorollConfig {
    /**
     * High while a note sounds; a sequencer's own gate when unset. Setting
     * it on a pattern draws what plays rather than the pattern.
     */
    gate?: unknown;
    /** One accent colour for every voice, or a hue per voice. */
    color?: PianorollColor;
    /** The lowest and highest note shown, as notes or V/Oct volts. */
    range?: [string | number, string | number];
    /**
     * Bars a signal's roll looks back, and how wide a pattern's roll is when
     * the pattern has no repeat short enough to show whole.
     */
    history?: number;
    /** Draw the exact pitch as a line over the notes. */
    trace?: boolean;
}

export type PianorollColor = 'single' | 'rainbow';

/** Voices a roll records; any past these are left out. */
export const MAX_PIANOROLL_LANES = 16;

/** Longest repeat, in bars, a pattern roll shows whole. */
export const MAX_SHOWN_REPEAT = 32;

/** Shortest history a roll takes, in bars. */
export const MIN_PIANOROLL_HISTORY = 1 / 64;

/**
 * A pattern's notes as the engine bakes them, in the pattern's cycles, with
 * the groove that moves when they start; null plays straight.
 */
export type PianorollPatternData = PianorollPattern & {
    groove: GrooveTemplate | null;
};

/** One `.pianoroll()` the editor draws under its call. */
export interface PianorollDef {
    /**
     * `pattern` draws a `$cycle`'s baked notes against the transport;
     * `signal` draws the notes the `_pianoroll` module `moduleId` records.
     */
    kind: 'pattern' | 'signal';
    /**
     * The roll's `_pianoroll`, which a traced pattern roll also has for its
     * trace; an untraced pattern roll's `$cycle`.
     */
    moduleId: string;
    /** Voices the roll can show at once. */
    lanes: number;
    color: PianorollColor;
    /** Lowest and highest semitone from `c4` shown; null fits the notes. */
    range: [number, number] | null;
    /**
     * Bars a signal roll looks back, and how wide a pattern roll is when its
     * pattern has no repeat short enough to show whole.
     */
    history: number;
    /** Whether the roll draws the exact pitch over its notes. */
    trace: boolean;
    pattern: PianorollPatternData | null;
    sourceLocation?: { line: number; column: number };
}

/** The live state a `_pianoroll` publishes; times in bars. */
export interface PianorollLiveState {
    playhead: number | null;
    /** `[lane, semitone, start, end]`, oldest first; a sounding note's end is null. */
    notes: [number, number, number, number | null][];
    /** `[start, end, name]`: what sounds over each stretch, named. */
    chords: [number, number, string][];
    /** Each voice's lowest and highest exact pitch per bin, when traced. */
    trace?: PianorollTrace;
}

/** A roll's exact pitch, binned like its notes. */
export interface PianorollTrace {
    /** Where the first bin starts, in bars. */
    first: number;
    /** Bars each bin spans. */
    width: number;
    /** Per voice, `low, high` semitones from `c4` per bin, oldest first; null where a bin has none. */
    lanes: (number | null)[][];
}
