import type {
    PianorollDef,
    PianorollLiveState,
} from '../../../shared/dsl/pianorollTypes';

/** Where a note or chord stands against the playhead. */
export type RollTime = 'past' | 'now' | 'next';

export interface RollNote {
    lane: number;
    semitone: number;
    /** Bars from the window's start. */
    start: number;
    end: number;
    time: RollTime;
}

export interface RollChord {
    start: number;
    end: number;
    name: string;
    time: RollTime;
}

/** Everything one drawing of a roll shows, in bars from the window's start. */
export interface RollFrame {
    /** Bars the window spans. */
    length: number;
    /** The playhead, for a pattern roll; a signal roll's now is its right edge. */
    playhead: number | null;
    /** The first bar's number on the ruler, or null for a signal roll's bars-ago ruler. */
    firstBar: number | null;
    notes: RollNote[];
    chords: RollChord[];
    /** Lowest and highest semitone from `c4` shown. */
    low: number;
    high: number;
    /** What sounds at the playhead: a chord or note name, and its notes. */
    current: { name: string; notes: string[] } | null;
}

/** The smallest stretch of keys an auto-fitted roll shows. */
const MIN_FITTED_SPAN = 12;

const NOTE_NAMES = [
    'c',
    'c#',
    'd',
    'd#',
    'e',
    'f',
    'f#',
    'g',
    'g#',
    'a',
    'a#',
    'b',
];

/** A semitone from `c4` named as mini-notation writes it (`f#3`). */
export function noteName(semitone: number): string {
    const midi = Math.round(semitone) + 60;
    return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function timeOf(start: number, end: number, now: number): RollTime {
    if (end <= now) {
        return 'past';
    }
    return start <= now ? 'now' : 'next';
}

/** The keys a roll shows: its pinned range, or the notes' with a key spare each side. */
function fitRange(
    pinned: [number, number] | null,
    notes: RollNote[],
): [number, number] {
    if (pinned) {
        return pinned;
    }
    if (notes.length === 0) {
        return [-12, 12];
    }
    let low = Math.min(...notes.map((n) => n.semitone)) - 1;
    let high = Math.max(...notes.map((n) => n.semitone)) + 1;
    const short = MIN_FITTED_SPAN - (high - low);
    if (short > 0) {
        low -= Math.floor(short / 2);
        high += Math.ceil(short / 2);
    }
    return [low, high];
}

function currentAt(
    now: number,
    notes: RollNote[],
    chords: RollChord[],
): RollFrame['current'] {
    const sounding = notes
        .filter((n) => n.start <= now && n.end > now)
        .map((n) => n.semitone)
        .sort((a, b) => a - b);
    if (sounding.length === 0) {
        return null;
    }
    const names = [...new Set(sounding)].map(noteName);
    const chord = chords.find((c) => c.start <= now && c.end > now);
    return { name: chord?.name ?? names.join(','), notes: names };
}

/**
 * The lanes of a pattern's notes: each note's place, lowest first, among the
 * notes that start with it.
 */
function stackLanes(
    notes: { start: number; semitone: number }[],
): Map<object, number> {
    const lanes = new Map<object, number>();
    const byStart = new Map<number, { start: number; semitone: number }[]>();
    for (const n of notes) {
        const key = Math.round(n.start * 1e6);
        byStart.set(key, [...(byStart.get(key) ?? []), n]);
    }
    for (const stack of byStart.values()) {
        stack
            .sort((a, b) => a.semitone - b.semitone)
            .forEach((n, i) => lanes.set(n, i));
    }
    return lanes;
}

/**
 * A pattern roll at clock position `bars`: the loop the playhead is in, or
 * the `history`-bar page when the pattern has no loop short enough to show.
 */
export function patternFrame(def: PianorollDef, bars: number): RollFrame {
    const pattern = def.pattern!;
    const { ribbonOffset, ribbonLength, loopStart, loopLength } = pattern;
    const logical =
        ribbonOffset + (((bars % ribbonLength) + ribbonLength) % ribbonLength);
    const length = loopLength ?? def.history;
    const windowStart =
        loopLength === null
            ? Math.floor(logical / length) * length
            : loopStart + Math.floor((logical - loopStart) / length) * length;
    // A loop's notes are written once, from `loopStart`; every lap of the
    // window repeats them.
    const shift = loopLength === null ? 0 : windowStart - loopStart;
    const now = logical - windowStart;
    const lanes = stackLanes(pattern.notes);
    const notes: RollNote[] = pattern.notes
        .map((n) => ({
            lane: lanes.get(n) ?? 0,
            semitone: n.semitone,
            start: n.start + shift - windowStart,
            end: n.end + shift - windowStart,
        }))
        .filter((n) => n.end > 0 && n.start < length)
        .map((n) => ({ ...n, time: timeOf(n.start, n.end, now) }));
    const chords: RollChord[] = pattern.chords
        .map((c) => ({
            end: c.end + shift - windowStart,
            name: c.name,
            start: c.start + shift - windowStart,
        }))
        .filter((c) => c.end > 0 && c.start < length)
        .map((c) => ({ ...c, time: timeOf(c.start, c.end, now) }));
    const [low, high] = fitRange(def.range, notes);
    return {
        chords,
        current: currentAt(now, notes, chords),
        firstBar: Math.floor(windowStart - loopStart) + 1,
        high,
        length,
        low,
        notes,
        playhead: now,
    };
}

/** A signal roll from its `_pianoroll`'s live state: the last `history` bars. */
export function signalFrame(
    def: PianorollDef,
    live: PianorollLiveState,
): RollFrame {
    const length = def.history;
    const now = live.playhead ?? 0;
    const from = now - length;
    const notes: RollNote[] = live.notes
        .map(([lane, semitone, start, end]) => ({
            lane,
            semitone,
            start: start - from,
            end: (end ?? now) - from,
            time: end === null ? ('now' as const) : ('past' as const),
        }))
        .filter((n) => n.end > 0 && n.end > n.start);
    const chords: RollChord[] = live.chords
        .map(([start, end, name]) => ({
            end: end - from,
            name,
            start: start - from,
            time: end >= now ? ('now' as const) : ('past' as const),
        }))
        .filter((c) => c.end > 0);
    const [low, high] = fitRange(def.range, notes);
    return {
        chords,
        current: currentAt(length - 1e-9, notes, chords),
        firstBar: null,
        high,
        length,
        low,
        notes,
        playhead: null,
    };
}
