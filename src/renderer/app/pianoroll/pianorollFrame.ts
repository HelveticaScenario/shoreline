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

/** A note ending at a written time, with the lap shift for folded overhangs. */
interface EndingNote {
    note: PatternNote;
    lapOffset: number;
}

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
    endings: Map<number, EndingNote[]>;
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
    const endings = new Map<number, EndingNote[]>();
    const addEnding = (at: number, entry: EndingNote) => {
        const endKey = key(at);
        const list = endings.get(endKey);
        if (list) {
            list.push(entry);
        } else {
            endings.set(endKey, [entry]);
        }
    };
    const periodEnd = pattern.ribbonOffset + pattern.period;
    for (const n of notes) {
        const stack = stacks.get(key(n.start));
        if (stack) {
            stack.push(n);
        } else {
            stacks.set(key(n.start), [n]);
        }
        starts.add(key(n.start));
        addEnding(n.end, { lapOffset: 0, note: n });
        if (
            pattern.period > 0 &&
            n.end > periodEnd + 1e-9 &&
            n.end <= periodEnd + pattern.period + 1e-9
        ) {
            addEnding(pattern.ribbonOffset + (n.end - periodEnd), {
                lapOffset: -pattern.period,
                note: n,
            });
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
 * Order-preserving min-cost matching between `onsets` and `candidates` by
 * semitone distance, matching `$cycle`'s `assign_nearest`. Returns `[onsetIdx,
 * candidateIdx]` pairs.
 */
function matchNearest(
    onsets: { note: PatternNote }[],
    candidates: { note: PatternNote }[],
): [number, number][] {
    if (onsets.length === 0 || candidates.length === 0) {
        return [];
    }
    const byPitch = (
        a: { pitch: number; idx: number },
        b: { pitch: number; idx: number },
    ) => a.pitch - b.pitch || a.idx - b.idx;
    const evs = onsets
        .map((o, idx) => ({ idx, pitch: o.note.semitone }))
        .sort(byPitch);
    const cands = candidates
        .map((c, idx) => ({ idx, pitch: c.note.semitone }))
        .sort(byPitch);
    const eventsAreRows = evs.length <= cands.length;
    const rows = eventsAreRows ? evs : cands;
    const cols = eventsAreRows ? cands : evs;
    const s = rows.length;
    const l = cols.length;
    const stride = l + 1;
    const decision = new Uint8Array((s + 1) * stride);
    let dpPrev = new Float64Array(stride);
    let dpCur = new Float64Array(stride);
    for (let i = 1; i <= s; i++) {
        dpCur[0] = Infinity;
        for (let j = 1; j <= l; j++) {
            const skip = dpCur[j - 1];
            const take = Number.isFinite(dpPrev[j - 1])
                ? dpPrev[j - 1] +
                  Math.abs(rows[i - 1].pitch - cols[j - 1].pitch)
                : Infinity;
            if (take < skip) {
                dpCur[j] = take;
                decision[i * stride + j] = 1;
            } else {
                dpCur[j] = skip;
                decision[i * stride + j] = 0;
            }
        }
        [dpPrev, dpCur] = [dpCur, dpPrev];
    }
    const pairs: [number, number][] = [];
    for (let i = s, j = l; i > 0 && j > 0;) {
        if (decision[i * stride + j]) {
            const rowIdx = rows[i - 1].idx;
            const colIdx = cols[j - 1].idx;
            pairs.push(eventsAreRows ? [rowIdx, colIdx] : [colIdx, rowIdx]);
            i--;
            j--;
        } else {
            j--;
        }
    }
    return pairs;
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

    // Notes on the clock, grouped by simultaneous onset. Free voices fill
    // first; remaining onsets match voices past their grooved end (matching
    // the sequencer's Tier 2) by min-cost pitch distance, dropping excess
    // onsets while active notes hold.
    type PlacedNote = {
        note: PatternNote;
        start: number;
        end: number;
        rawEnd: number;
    };
    const placed: PlacedNote[] = [];
    const sounding: PlacedNote[] = [];
    const flushBatch = (
        batch: PlacedNote[],
        rawStart: number,
        start: number,
    ) => {
        for (let i = sounding.length - 1; i >= 0; i--) {
            if (sounding[i].end <= start) {
                sounding.splice(i, 1);
            }
        }
        const free = Math.max(0, def.lanes - sounding.length);
        const takeFree = Math.min(free, batch.length);
        for (let i = 0; i < takeFree; i++) {
            sounding.push(batch[i]);
            placed.push(batch[i]);
        }
        if (takeFree >= batch.length) {
            return;
        }
        const remaining = batch.slice(takeFree);
        const endedIndices: number[] = [];
        const endedVoices: PlacedNote[] = [];
        for (let i = 0; i < sounding.length; i++) {
            if (sounding[i].rawEnd <= rawStart + 1e-9) {
                endedIndices.push(i);
                endedVoices.push(sounding[i]);
            }
        }
        const matched = matchNearest(remaining, endedVoices);
        const stolen = new Set<number>();
        for (const [onsetIdx, candIdx] of matched) {
            const voiceIdx = endedIndices[candIdx];
            sounding[voiceIdx].end = start;
            stolen.add(voiceIdx);
            placed.push(remaining[onsetIdx]);
        }
        for (let i = sounding.length - 1; i >= 0; i--) {
            if (stolen.has(i)) {
                sounding.splice(i, 1);
            }
        }
        for (const [onsetIdx] of matched) {
            sounding.push(remaining[onsetIdx]);
        }
    };
    let batch: PlacedNote[] = [];
    let batchRawStart = 0;
    let batchStart = 0;
    for (const [note, shift] of laps(
        laid.notes,
        pattern,
        from - laid.longestNote - reach,
        to + reach,
    )) {
        const rawStart = note.start + shift;
        const start = straight(rawStart);
        const here: PlacedNote = {
            end: start + note.end - note.start,
            note,
            rawEnd: note.end + shift,
            start,
        };
        if (batch.length > 0 && rawStart - batchRawStart > 1e-9) {
            flushBatch(batch, batchRawStart, batchStart);
            batch = [];
        }
        if (batch.length === 0) {
            batchRawStart = rawStart;
            batchStart = start;
        }
        batch.push(here);
    }
    if (batch.length > 0) {
        flushBatch(batch, batchRawStart, batchStart);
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
        for (const { note: n, lapOffset } of ending) {
            const groovedStart = n.start + shift + lapOffset;
            if (groovedStart < -1e-9) {
                continue;
            }
            latest = Math.max(latest, straight(groovedStart) + n.end - n.start);
        }
        return latest === -Infinity ? straight(t + shift) : latest;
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
    // Clip each chord to the earliest non-inverted chord that follows it so a
    // swung-late note cannot produce negative-width or overlapping chord cells.
    let nextStart = Infinity;
    for (let i = spans.length - 1; i >= 0; i--) {
        const clippedEnd = Math.min(spans[i].end, nextStart);
        spans[i].end = clippedEnd;
        if (clippedEnd > spans[i].start) {
            nextStart = Math.min(nextStart, spans[i].start);
        }
    }
    const chords: RollChord[] = [];
    for (const span of spans) {
        const start = span.start - from;
        const end = span.end - from;
        if (end > start && end > 0 && start < length) {
            chords.push({
                end,
                name: span.name,
                start,
                time: timeOf(start, end, now),
            });
        }
    }

    // Every note of the period is known, so the keys hold still as it scrolls.
    const [low, high] = fitRange(def.range, laid.notes);
    const wholePeriod = Number.isInteger(period) && period > 0 ? period : null;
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
