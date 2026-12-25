import { gridOf, straightTimeOf } from '../../../shared/dsl/grooveTiming';
import type { PianorollPatternData } from '../../../shared/dsl/pianorollTypes';

type PatternNote = PianorollPatternData['notes'][number];

/** A note as it sounds on the clock, cut short when its voice is taken. */
export interface PlacedNote {
    note: PatternNote;
    start: number;
    end: number;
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
export function* laps<T extends { start: number }>(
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

/** Where on the straight clock `pattern`'s groove brings a written time round. */
export function straightOf(
    pattern: PianorollPatternData,
): (grooved: number) => number {
    const { groove } = pattern;
    return groove ? (t) => straightTimeOf(groove, t) : (t) => t;
}

/** How far a groove can move a start: under one of its grid steps. */
export function reachOf(pattern: PianorollPatternData): number {
    return pattern.groove ? 1 / gridOf(pattern.groove) : 0;
}

/**
 * Order-preserving min-cost matching between `onsets` and `candidates` by
 * pitch distance, matching `$cycle`'s `assign_nearest` down to its ties.
 * Returns `[onsetIdx, candidateIdx]` pairs.
 */
function matchNearest(
    onsets: number[],
    candidates: number[],
): [number, number][] {
    if (onsets.length === 0 || candidates.length === 0) {
        return [];
    }
    const byPitch = (
        a: { pitch: number; idx: number },
        b: { pitch: number; idx: number },
    ) => a.pitch - b.pitch || a.idx - b.idx;
    const evs = onsets.map((pitch, idx) => ({ idx, pitch })).sort(byPitch);
    const cands = candidates
        .map((pitch, idx) => ({ idx, pitch }))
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

/** One of the sequencer's voices. */
interface Voice {
    /** The note it holds, written `shift` bars before where it lies on the clock. */
    note: PatternNote | null;
    shift: number;
    /** Where that note ends on the straight clock, and its written end. */
    end: number;
    rawEnd: number;
    /** The pitch it last held, which voice leading measures from. */
    last: number;
    /** The note as drawn, in a replay that draws. */
    placed: PlacedNote | null;
}

interface Onset {
    note: PatternNote;
    shift: number;
    start: number;
    end: number;
    rawEnd: number;
}

/** Places `onsets` from `candidates` (voice indices) left unplaced so far. */
function assignNearest(
    onsets: Onset[],
    assigned: (number | null)[],
    candidates: number[],
    voices: Voice[],
) {
    const open = onsets.flatMap((_, i) => (assigned[i] === null ? [i] : []));
    const pairs = matchNearest(
        open.map((i) => onsets[i].note.semitone),
        candidates.map((v) => voices[v].last),
    );
    for (const [onset, candidate] of pairs) {
        assigned[open[onset]] = candidates[candidate];
    }
}

/**
 * Gives a batch of simultaneous onsets voices as `$cycle` does: free voices
 * first, then voices whose note has passed its written end and only sounds
 * out its grooved length, each by nearest pitch. Onsets left over are dropped.
 */
function assign(
    voices: Voice[],
    batch: Onset[],
    rawStart: number,
    placed: PlacedNote[] | null,
) {
    const { start } = batch[0];
    const assigned: (number | null)[] = batch.map(() => null);
    const free: number[] = [];
    const ended: number[] = [];
    voices.forEach((v, i) => {
        if (v.note === null || v.end <= start) {
            free.push(i);
        } else if (v.rawEnd <= rawStart + 1e-9) {
            ended.push(i);
        }
    });
    assignNearest(batch, assigned, free, voices);
    if (assigned.includes(null)) {
        assignNearest(batch, assigned, ended, voices);
    }
    batch.forEach((onset, i) => {
        const index = assigned[i];
        if (index === null) {
            return;
        }
        const v = voices[index];
        if (v.placed && v.end > start) {
            v.placed.end = start;
        }
        v.note = onset.note;
        v.shift = onset.shift;
        v.end = onset.end;
        v.rawEnd = onset.rawEnd;
        v.last = onset.note.semitone;
        v.placed = null;
        if (placed) {
            v.placed = { end: onset.end, note: onset.note, start };
            placed.push(v.placed);
        }
    });
}

/** Plays every onset between `from` and `to` on the clock through `voices`. */
function play(
    voices: Voice[],
    notes: PatternNote[],
    pattern: PianorollPatternData,
    from: number,
    to: number,
    placed: PlacedNote[] | null,
) {
    const straight = straightOf(pattern);
    let batch: Onset[] = [];
    let batchRaw = 0;
    for (const [note, shift] of laps(notes, pattern, from, to)) {
        const rawStart = note.start + shift;
        if (batch.length > 0 && rawStart - batchRaw > 1e-9) {
            assign(voices, batch, batchRaw, placed);
            batch = [];
        }
        if (batch.length === 0) {
            batchRaw = rawStart;
        }
        const start = straight(rawStart);
        batch.push({
            end: start + note.end - note.start,
            note,
            rawEnd: note.end + shift,
            shift,
            start,
        });
    }
    if (batch.length > 0) {
        assign(voices, batch, batchRaw, placed);
    }
}

/** A voice at the start of a lap, its times relative to that start. */
type SavedVoice = Omit<Voice, 'placed'>;

/** The voices at the start of every lap so far, from a clock that starts with them all free on `c4`. */
interface VoiceHistory {
    laps: SavedVoice[][];
    /** Where the laps' voices start to repeat, once they are seen to. */
    cycle: { from: number; length: number } | null;
    seen: Map<string, number>;
    /** Whether every lap of the groove is the same, so repeated voices stay repeated. */
    periodic: boolean;
}

const histories = new WeakMap<
    PianorollPatternData,
    Map<number, VoiceHistory>
>();

function historyOf(pattern: PianorollPatternData, lanes: number): VoiceHistory {
    let byLanes = histories.get(pattern);
    if (!byLanes) {
        byLanes = new Map();
        histories.set(pattern, byLanes);
    }
    let history = byLanes.get(lanes);
    if (!history) {
        const { groove, period } = pattern;
        const steps = groove ? period * gridOf(groove) : 0;
        const periodic =
            !groove ||
            (!groove.random &&
                Math.abs(steps - Math.round(steps)) < 1e-9 &&
                Math.round(steps) % groove.timing.length === 0);
        history = {
            cycle: null,
            laps: [
                Array.from({ length: lanes }, () => ({
                    end: 0,
                    last: 0,
                    note: null,
                    rawEnd: 0,
                    shift: 0,
                })),
            ],
            periodic,
            seen: new Map(),
        };
        byLanes.set(lanes, history);
    }
    return history;
}

function restore(
    saved: SavedVoice[],
    at: number,
    pattern: PianorollPatternData,
    placed: PlacedNote[] | null,
): Voice[] {
    const straight = straightOf(pattern);
    return saved.map((v) => {
        const voice: Voice = {
            ...v,
            end: v.end + at,
            placed: null,
            rawEnd: v.rawEnd + at,
            shift: v.shift + at,
        };
        if (placed && voice.note) {
            voice.placed = {
                end: voice.end,
                note: voice.note,
                start: straight(voice.note.start + voice.shift),
            };
            placed.push(voice.placed);
        }
        return voice;
    });
}

/** The voices at the start of lap `lap`, relative to its start. */
function voicesAt(
    history: VoiceHistory,
    lap: number,
    notes: PatternNote[],
    pattern: PianorollPatternData,
): SavedVoice[] {
    const { period } = pattern;
    const reach = reachOf(pattern);
    const index = new Map(notes.map((n, i) => [n, i]));
    const idOf = (saved: SavedVoice[]) =>
        saved
            .map((v) =>
                v.note
                    ? `${index.get(v.note)}:${Math.round(v.shift * 1e6)}:${v.last}`
                    : `-:${v.last}`,
            )
            .join('|');
    if (history.periodic && history.seen.size === 0) {
        history.seen.set(idOf(history.laps[0]), 0);
    }
    while (!history.cycle && history.laps.length <= lap) {
        const k = history.laps.length - 1;
        const voices = restore(history.laps[k], k * period, pattern, null);
        play(voices, notes, pattern, k * period, (k + 1) * period, null);
        const at = (k + 1) * period;
        // A note over before any onset of the next lap can start holds its
        // voice no longer.
        const saved = voices.map(({ note, shift, end, rawEnd, last }) =>
            note && end > at - reach
                ? {
                      end: end - at,
                      last,
                      note,
                      rawEnd: rawEnd - at,
                      shift: shift - at,
                  }
                : { end: 0, last, note: null, rawEnd: 0, shift: 0 },
        );
        history.laps.push(saved);
        if (history.periodic) {
            const id = idOf(saved);
            const first = history.seen.get(id);
            if (first === undefined) {
                history.seen.set(id, k + 1);
            } else {
                history.cycle = { from: first, length: k + 1 - first };
            }
        }
    }
    const { cycle } = history;
    if (cycle && lap >= history.laps.length) {
        return history.laps[cycle.from + ((lap - cycle.from) % cycle.length)];
    }
    return history.laps[lap];
}

/**
 * The notes `$cycle` plays with `lanes` voices that start on the clock
 * between `from` and `to`, with those still sounding at `from`, each cut short
 * where its voice is taken. The voices are followed from clock 0, so a note
 * is drawn whenever the sequencer plays it, wherever the window starts.
 */
export function placedNotes(
    notes: PatternNote[],
    pattern: PianorollPatternData,
    lanes: number,
    from: number,
    to: number,
): PlacedNote[] {
    const { period } = pattern;
    if (!(period > 0) || lanes <= 0) {
        return [];
    }
    const lap = Math.max(0, Math.floor(from / period));
    const saved = voicesAt(historyOf(pattern, lanes), lap, notes, pattern);
    const placed: PlacedNote[] = [];
    const voices = restore(saved, lap * period, pattern, placed);
    play(voices, notes, pattern, lap * period, to, placed);
    return placed;
}
