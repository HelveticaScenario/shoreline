import { gridOf, straightTimeOf } from '../../../shared/dsl/grooveTiming';
import type {
    PianorollDef,
    PianorollLiveState,
    PianorollPatternData,
} from '../../../shared/dsl/pianorollTypes';
import { mod, voltsToNoteName } from '../../../shared/dsl/sliderUnits';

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

/** One voice's exact pitch, binned. */
export interface RollTrace {
    /** Where the first bin starts, in bars from the window's start. */
    start: number;
    /** Bars each bin spans. */
    width: number;
    /** Runs of bins with a pitch: `[bin, low, high, low, high, …]`. */
    runs: number[][];
}

/** Everything one drawing of a roll shows, in bars from the window's start. */
export interface RollFrame {
    /** Bars the window spans. */
    length: number;
    /** Where the window starts on the bar clock. */
    from: number;
    /** The number shown over clock bar `bar`. */
    barLabel: (bar: number) => string;
    /** The bars the numbers count over before starting again, if they do. */
    barPeriod: number | null;
    /** The playhead, for a pattern roll; a signal roll's now is its right edge. */
    playhead: number | null;
    notes: RollNote[];
    chords: RollChord[];
    trace: RollTrace[];
    /** Lowest and highest semitone from `c4` shown. */
    low: number;
    high: number;
    /** What sounds at the playhead: its name, and its notes. */
    current: { name: string; notes: string[] } | null;
}

/** The smallest stretch of keys an auto-fitted roll shows. */
const MIN_FITTED_SPAN = 12;

/** A semitone from `c4` named as mini-notation writes it (`f#3`). */
export function noteName(semitone: number): string {
    return voltsToNoteName(semitone / 12);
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
    notes: { semitone: number }[],
): [number, number] {
    if (pinned) {
        return pinned;
    }
    if (notes.length === 0) {
        return [-12, 12];
    }
    let low = Infinity;
    let high = -Infinity;
    for (const n of notes) {
        low = Math.min(low, n.semitone - 1);
        high = Math.max(high, n.semitone + 1);
    }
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
    const chord = chords.find((c) => c.start <= now && c.end > now);
    if (!chord) {
        return null;
    }
    const sounding = notes
        .filter((n) => n.start <= now && n.end > now)
        .map((n) => n.semitone)
        .sort((a, b) => a - b);
    return { name: chord.name, notes: [...new Set(sounding)].map(noteName) };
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
    return trace.lanes.map((runs) => ({
        runs,
        start: trace.first - from,
        width: trace.width,
    }));
}

type PatternNote = PianorollPatternData['notes'][number];
type PatternChord = PianorollPatternData['chords'][number];

/** A pattern's notes and chords, sorted by start, ready to lay out. */
interface Laid {
    notes: PatternNote[];
    /** Each note's place, lowest first, among the notes that start with it. */
    lanes: Map<PatternNote, number>;
    chords: PatternChord[];
    /** The longest note and chord, so a window finds those that started before it. */
    longestNote: number;
    longestChord: number;
    /** Note starts, and the notes ending at each end, keyed in millionths. */
    starts: Set<number>;
    endings: Map<number, PatternNote[]>;
}

const laidCache = new WeakMap<PianorollPatternData, Laid>();

const key = (t: number) => Math.round(t * 1e6);

function laidOut(pattern: PianorollPatternData): Laid {
    const cached = laidCache.get(pattern);
    if (cached) {
        return cached;
    }
    const notes = [...pattern.notes].sort((a, b) => a.start - b.start);
    const chords = [...pattern.chords].sort((a, b) => a.start - b.start);
    const lanes = new Map<PatternNote, number>();
    const stacks = new Map<number, PatternNote[]>();
    const starts = new Set<number>();
    const endings = new Map<number, PatternNote[]>();
    for (const n of notes) {
        const stack = stacks.get(key(n.start));
        if (stack) {
            stack.push(n);
        } else {
            stacks.set(key(n.start), [n]);
        }
        starts.add(key(n.start));
        const endKey = key(n.end);
        const ending = endings.get(endKey);
        if (ending) {
            ending.push(n);
        } else {
            endings.set(endKey, [n]);
        }
    }
    for (const stack of stacks.values()) {
        stack
            .sort((a, b) => a.semitone - b.semitone)
            .forEach((n, i) => lanes.set(n, i));
    }
    const laid: Laid = {
        chords,
        endings,
        lanes,
        longestChord: chords.reduce((l, c) => Math.max(l, c.end - c.start), 0),
        longestNote: notes.reduce((l, n) => Math.max(l, n.end - n.start), 0),
        notes,
        starts,
    };
    laidCache.set(pattern, laid);
    return laid;
}

/** The first index in `items`, sorted by start, starting at or after `t`. */
function firstFrom(items: { start: number }[], t: number): number {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (items[mid].start < t) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

/**
 * Every lap of `items` that starts on the clock between `from` and `to`
 * bars, with the shift from where it is written to where it lies on the
 * clock. The pattern's period repeats from clock 0, which plays the ribbon's
 * offset, for as long as the clock runs.
 */
function* laps<T extends { start: number }>(
    items: T[],
    pattern: PianorollPatternData,
    from: number,
    to: number,
): Generator<[T, number]> {
    const { period, ribbonOffset } = pattern;
    if (!(period > 0)) {
        return;
    }
    for (
        let lap = Math.max(0, Math.floor(from / period));
        lap * period < to;
        lap++
    ) {
        const shift = lap * period - ribbonOffset;
        for (
            let i = firstFrom(items, from - shift);
            i < items.length && items[i].start + shift < to;
            i++
        ) {
            if (items[i].start + shift >= 0) {
                yield [items[i], shift];
            }
        }
    }
}

/**
 * A pattern roll at clock position `bars`, scrolling `def.history` bars wide
 * with the playhead held in the middle. Each note starts where the groove
 * brings it round, and lasts as long as it is written. `live` holds its
 * trace, when it has one.
 */
export function patternFrame(
    def: PianorollDef,
    bars: number,
    live?: PianorollLiveState,
): RollFrame {
    const pattern = def.pattern!;
    const { period, groove } = pattern;
    const laid = laidOut(pattern);
    const length = def.history;
    const from = bars - length / 2;
    const now = length / 2;
    const to = from + length;
    const straight = (grooved: number) =>
        groove ? straightTimeOf(groove, grooved) : grooved;
    // A groove moves a start by under one of its grid steps, so the window
    // gathers the laps that far either side of it.
    const reach = groove ? 1 / gridOf(groove) : 0;

    // Notes on the clock, in the order they start. A note starting while
    // every voice sounds takes the voice of the sounding note nearest in
    // pitch and cuts it short, as the sequencer does when a groove makes a
    // late note overlap the next.
    const placed: { note: PatternNote; start: number; end: number }[] = [];
    const sounding: typeof placed = [];
    for (const [note, shift] of laps(
        laid.notes,
        pattern,
        from - laid.longestNote - reach,
        to + reach,
    )) {
        const start = straight(note.start + shift);
        const here = { end: start + note.end - note.start, note, start };
        for (let i = sounding.length - 1; i >= 0; i--) {
            if (sounding[i].end <= start) {
                sounding.splice(i, 1);
            }
        }
        if (sounding.length >= def.lanes) {
            let nearest = 0;
            sounding.forEach((other, i) => {
                const distance = (o: typeof here) =>
                    Math.abs(o.note.semitone - note.semitone);
                if (distance(other) < distance(sounding[nearest])) {
                    nearest = i;
                }
            });
            sounding.splice(nearest, 1)[0].end = start;
        }
        sounding.push(here);
        placed.push(here);
    }
    const notes: RollNote[] = [];
    for (const { note, start: at, end: until } of placed) {
        const start = at - from;
        const end = until - from;
        // A note whose voice was taken as it started never sounds.
        if (end > start && end > 0 && start < length) {
            notes.push({
                end,
                lane: laid.lanes.get(note) ?? 0,
                semitone: note.semitone,
                start,
                time: timeOf(start, end, now),
            });
        }
    }

    // A chord starts where its notes start, moved by the groove, and ends
    // where they end, a written length after their start; it ends by the time
    // the next one starts.
    const viaEnding = (t: number, shift: number) => {
        const ending = laid.endings.get(key(t));
        if (!ending) {
            return straight(t + shift);
        }
        let latest = -Infinity;
        for (const n of ending) {
            latest = Math.max(
                latest,
                straight(n.start + shift) + n.end - n.start,
            );
        }
        return latest;
    };
    const startOf = (t: number, shift: number) =>
        laid.starts.has(key(t)) ? straight(t + shift) : viaEnding(t, shift);
    const spans = [
        ...laps(
            laid.chords,
            pattern,
            from - laid.longestChord - reach,
            to + reach,
        ),
    ].map(([c, shift]) => ({
        end: viaEnding(c.end, shift),
        name: c.name,
        start: startOf(c.start, shift),
    }));
    const chords: RollChord[] = [];
    spans.forEach((span, i) => {
        const start = span.start - from;
        const end = Math.min(span.end, spans[i + 1]?.start ?? Infinity) - from;
        if (end > 0 && start < length) {
            chords.push({
                end,
                name: span.name,
                start,
                time: timeOf(start, end, now),
            });
        }
    });

    // Every note of the period is known, so the keys hold still as it scrolls.
    const [low, high] = fitRange(def.range, laid.notes);
    const wholePeriod = Number.isInteger(period) ? period : null;
    return {
        barLabel:
            wholePeriod !== null
                ? (bar) => String(Math.floor(mod(bar, wholePeriod)) + 1)
                : (bar) => String(bar + 1),
        barPeriod: wholePeriod,
        chords,
        current: currentAt(now, notes, chords),
        from,
        high,
        length,
        low,
        notes,
        playhead: now,
        trace: tracesOf(live, from),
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
        barLabel: (bar) => String(bar + 1),
        barPeriod: null,
        chords,
        current: currentAt(length - 1e-9, notes, chords),
        from,
        high,
        length,
        low,
        notes,
        playhead: null,
        trace: tracesOf(live, from),
    };
}
