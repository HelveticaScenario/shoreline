import type {
    PianorollDef,
    PianorollLiveState,
    PianorollPatternData,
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
    /** How hard the note starts, from 0 to 1. */
    velocity: number;
}

export interface RollChord {
    start: number;
    end: number;
    name: string;
    time: RollTime;
}

/** One voice's exact pitch, a `low, high` pair of semitones per bin. */
export interface RollTrace {
    /** Where the first bin starts, in bars from the window's start. */
    start: number;
    /** Bars each bin spans. */
    width: number;
    spans: (number | null)[];
}

/** A bar line on the ruler. */
export interface RollBar {
    /** Which bar of the clock this is, counted from 0. */
    bar: number;
    /** Bars from the window's start; the first may lie before it. */
    at: number;
    label: string;
}

/** Everything one drawing of a roll shows, in bars from the window's start. */
export interface RollFrame {
    /** Bars the window spans. */
    length: number;
    /** How far the window's start lies past a bar line, so beats line up. */
    phase: number;
    /** The playhead, for a pattern roll; a signal roll's now is its right edge. */
    playhead: number | null;
    bars: RollBar[];
    notes: RollNote[];
    chords: RollChord[];
    trace: RollTrace[];
    /** Lowest and highest semitone from `c4` shown. */
    low: number;
    high: number;
    /** What sounds at the playhead: a chord or note name, and its notes. */
    current: { name: string; notes: string[] } | null;
}

/** The smallest stretch of keys an auto-fitted roll shows. */
const MIN_FITTED_SPAN = 12;

/**
 * How far, in bars, a heard note may start from the pattern note it plays:
 * a groove moves a note by less than one step of its grid.
 */
const HEARD_NOTE_DISTANCE = 1 / 8;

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

type PatternNote = PianorollPatternData['notes'][number];

const heardCache = new WeakMap<PianorollLiveState, Map<PatternNote, number>>();

/**
 * The velocity each of a pattern's notes was last heard at, matching what
 * its `_pianoroll` recorded to the note at the same place in the pattern.
 */
function heardVelocities(
    pattern: PianorollPatternData,
    live: PianorollLiveState,
): Map<PatternNote, number> {
    const cached = heardCache.get(live);
    if (cached) {
        return cached;
    }
    const { ribbonOffset, ribbonLength, loopStart, loopLength } = pattern;
    const wrap = (x: number, length: number) =>
        ((x % length) + length) % length;
    const placeOf = (clock: number) => {
        const logical = ribbonOffset + wrap(clock, ribbonLength);
        return loopLength === null
            ? logical
            : loopStart + wrap(logical - loopStart, loopLength);
    };
    const distance = (a: number, b: number) => {
        const d = Math.abs(a - b);
        return loopLength === null ? d : Math.min(d, loopLength - d);
    };
    const bySemitone = new Map<number, PatternNote[]>();
    for (const n of pattern.notes) {
        const key = Math.round(n.semitone);
        bySemitone.set(key, [...(bySemitone.get(key) ?? []), n]);
    }
    const heard = new Map<PatternNote, number>();
    // Oldest first, so each note keeps the last velocity it was heard at.
    for (const [, semitone, start, , velocity] of live.notes) {
        const place = placeOf(start);
        let nearest: PatternNote | undefined;
        let nearestDistance = HEARD_NOTE_DISTANCE;
        for (const n of bySemitone.get(semitone) ?? []) {
            const d = distance(n.start, place);
            if (d <= nearestDistance) {
                nearest = n;
                nearestDistance = d;
            }
        }
        if (nearest) {
            heard.set(nearest, velocity);
        }
    }
    heardCache.set(live, heard);
    return heard;
}

/** The bars of a window from `from` to `from + length`, labelled by `label`. */
function barLines(
    from: number,
    length: number,
    label: (bar: number) => string,
): RollBar[] {
    const bars: RollBar[] = [];
    // The bar the window starts inside is included, so its number stays in
    // view; bars before the clock's first have no number.
    for (let bar = Math.max(0, Math.floor(from)); bar <= from + length; bar++) {
        bars.push({ at: bar - from, bar, label: label(bar) });
    }
    return bars;
}

/** The voices' traces in a window whose start lies `from` bars into the clock. */
function tracesOf(
    live: PianorollLiveState | undefined,
    from: number,
): RollTrace[] {
    const trace = live?.trace;
    if (!trace) {
        return [];
    }
    return trace.lanes.map((spans) => ({
        spans,
        start: trace.first - from,
        width: trace.width,
    }));
}

/** How far `from` lies past the bar line before it. */
function phaseOf(from: number): number {
    return from - Math.floor(from);
}

/**
 * A pattern roll at clock position `bars`, scrolling with the playhead held
 * in the middle: the loop's length either side when the pattern has one,
 * else `history` bars. Each note is as loud as `live` last heard it, and
 * full until then.
 */
export function patternFrame(
    def: PianorollDef,
    bars: number,
    live?: PianorollLiveState,
): RollFrame {
    const pattern = def.pattern!;
    const { ribbonOffset, ribbonLength, loopStart, loopLength } = pattern;
    const logical =
        ribbonOffset + (((bars % ribbonLength) + ribbonLength) % ribbonLength);
    const length = loopLength ?? def.history;
    const from = logical - length / 2;
    const now = length / 2;
    // A loop's notes are written once, from `loopStart`; every lap repeats
    // them, so the window gathers each lap it overlaps.
    const shifts =
        loopLength === null
            ? [0]
            : Array.from(
                  {
                      length:
                          Math.floor((from + length - loopStart) / length) -
                          Math.floor((from - loopStart) / length) +
                          1,
                  },
                  (_, i) =>
                      (Math.floor((from - loopStart) / length) + i) * length,
              );
    const lanes = stackLanes(pattern.notes);
    const heard = live && heardVelocities(pattern, live);
    const notes: RollNote[] = shifts
        .flatMap((shift) =>
            pattern.notes.map((n) => ({
                end: n.end + shift - from,
                lane: lanes.get(n) ?? 0,
                semitone: n.semitone,
                start: n.start + shift - from,
                velocity: heard?.get(n) ?? 1,
            })),
        )
        .filter((n) => n.end > 0 && n.start < length)
        .map((n) => ({ ...n, time: timeOf(n.start, n.end, now) }));
    const chords: RollChord[] = shifts
        .flatMap((shift) =>
            pattern.chords.map((c) => ({
                end: c.end + shift - from,
                name: c.name,
                start: c.start + shift - from,
            })),
        )
        .filter((c) => c.end > 0 && c.start < length)
        .map((c) => ({ ...c, time: timeOf(c.start, c.end, now) }));
    const [low, high] = fitRange(def.range, notes);
    const barNumber = (bar: number) =>
        loopLength === null
            ? String(bar + 1)
            : String(
                  Math.floor(
                      (((bar - loopStart) % loopLength) + loopLength) %
                          loopLength,
                  ) + 1,
              );
    return {
        bars: barLines(from, length, barNumber),
        chords,
        current: currentAt(now, notes, chords),
        high,
        length,
        low,
        notes,
        phase: phaseOf(from),
        playhead: now,
        trace: tracesOf(live, bars - now),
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
        .map(([lane, semitone, start, end, velocity]) => ({
            lane,
            semitone,
            start: start - from,
            end: (end ?? now) - from,
            time: end === null ? ('now' as const) : ('past' as const),
            velocity,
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
        bars: barLines(from, length, (bar) => String(bar + 1)),
        chords,
        current: currentAt(length - 1e-9, notes, chords),
        high,
        length,
        low,
        notes,
        phase: phaseOf(from),
        playhead: null,
        trace: tracesOf(live, from),
    };
}
