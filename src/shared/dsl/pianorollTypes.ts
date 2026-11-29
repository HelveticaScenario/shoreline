/** Options accepted by `.pianoroll()`. */
export interface PianorollConfig {
    /** High while a note sounds; a sequencer's own gate when unset. */
    gate?: unknown;
    /** One accent colour for every voice, or a hue per voice. */
    color?: PianorollColor;
    /** The lowest and highest note shown, as notes or V/Oct volts. */
    range?: [string | number, string | number];
    /** How many bars a signal's roll looks back. */
    history?: number;
}

export type PianorollColor = 'single' | 'rainbow';

/** A stretch over which the same stack sounds, named in mini-notation. */
export interface PianorollChord {
    start: number;
    end: number;
    name: string;
}

/** A pattern's notes, as the engine bakes them, in the pattern's cycles. */
export interface PianorollPatternData {
    /** Where the notes start repeating. */
    loopStart: number;
    /** How long the repeating stretch is; null when it is too long to show whole. */
    loopLength: number | null;
    /** The ribbon the clock folds into. */
    ribbonOffset: number;
    ribbonLength: number;
    notes: { start: number; end: number; semitone: number }[];
    chords: PianorollChord[];
}

/** One `.pianoroll()` the editor draws under its call. */
export interface PianorollDef {
    /**
     * `pattern` draws a `$cycle`'s baked notes against the transport;
     * `signal` draws the notes the `_pianoroll` module `moduleId` records.
     */
    kind: 'pattern' | 'signal';
    /** The `$cycle` a pattern roll reads, or a signal roll's `_pianoroll`. */
    moduleId: string;
    /** Voices the roll can show at once. */
    lanes: number;
    color: PianorollColor;
    /** Lowest and highest semitone from `c4` shown; null fits the notes. */
    range: [number, number] | null;
    /** Bars a signal roll looks back, and a pattern roll's page when it has no loop to show. */
    history: number;
    pattern: PianorollPatternData | null;
    sourceLocation?: { line: number; column: number };
}

/** The live state a `_pianoroll` publishes; times in bars. */
export interface PianorollLiveState {
    playhead: number | null;
    /** `[lane, semitone, start, end]`, oldest first; a sounding note's end is null. */
    notes: [number, number, number, number | null][];
    chords: [number, number, string][];
}
