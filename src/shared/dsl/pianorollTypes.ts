import type { PatchLocation } from '@shoreline/lang';
import type { PianorollPattern } from '@modular/core';
import type { GrooveTemplate } from './grooveTiming';

/** Options accepted by `.pianoroll()`, documented in `PIANOROLL_OPTIONS`. */
export interface PianorollConfig {
    gate?: unknown;
    color?: PianorollColor;
    range?: [string | number, string | number];
    history?: number;
    trace?: boolean;
}

export type PianorollColor = 'single' | 'rainbow';

/**
 * Longest repeat, in bars, a pattern roll shows whole. The renderer bundles
 * this module, so it mirrors the engine's limit rather than loading it.
 */
export const MAX_SHOWN_REPEAT = 32;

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
    sourceLocation?: PatchLocation;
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
    /**
     * Per voice, runs of bins with a pitch, oldest first: `[bin, low, high,
     * low, high, …]`, semitones from `c4` from window bin `bin` on.
     */
    lanes: number[][][];
}
