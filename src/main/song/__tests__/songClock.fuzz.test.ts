import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
    SongClock,
    TICK_MS,
    delayUntil,
    readingOf,
    type ClockReading,
    type ClockTimers,
} from '../songClock';
import { fuzzOptions } from './fuzzRuns';

/**
 * A transport whose tempo changes at given times, and timers that fire late
 * by up to `jitter` ms, on a virtual clock.
 */
function rig(
    tempos: { at: number; bpm: number }[],
    beatsPerBar: number,
    lateness: number[],
) {
    let now = 0;
    let fired = 0;
    const queue: { at: number; run: () => void; handle: number }[] = [];
    let handles = 0;
    const timers: ClockTimers = {
        clearTimeout: (handle) => {
            const i = queue.findIndex((t) => t.handle === handle);
            if (i >= 0) {
                queue.splice(i, 1);
            }
        },
        setTimeout: (run, ms) => {
            const late = lateness[fired++ % lateness.length];
            queue.push({ at: now + ms + late, handle: ++handles, run });
            return handles;
        },
    };
    /** The bar position at `t` ms, integrating the tempo. */
    const barAt = (t: number) => {
        let bar = 0;
        for (const [i, { at, bpm }] of tempos.entries()) {
            const end = tempos[i + 1]?.at ?? Infinity;
            if (t <= at) {
                break;
            }
            bar += ((Math.min(t, end) - at) * bpm) / 60_000 / beatsPerBar;
        }
        return bar;
    };
    const bpmAt = (t: number) => tempos.findLast(({ at }) => at <= t)!.bpm;
    const read = (): ClockReading =>
        readingOf({
            bar: Math.floor(barAt(now)),
            barPhase: barAt(now) % 1,
            bpm: bpmAt(now),
            isPlaying: true,
            sessionBar: 0,
            sessionClockActive: false,
            timeSigDenominator: 4,
            timeSigNumerator: beatsPerBar,
        });
    const advanceTo = (end: number) => {
        while (queue.length > 0) {
            queue.sort((a, b) => a.at - b.at);
            if (queue[0].at > end) {
                break;
            }
            const timer = queue.shift()!;
            now = timer.at;
            timer.run();
        }
        now = end;
    };
    return {
        advanceTo,
        barAt,
        clock: new SongClock(read, timers),
        now: () => now,
    };
}

/** The first time the bar position reaches `bar`, to within a millisecond. */
function crossing(barAt: (t: number) => number, bar: number, end: number) {
    let lo = 0;
    let hi = end;
    if (barAt(hi) < bar) {
        return null;
    }
    while (hi - lo > 0.01) {
        const mid = (lo + hi) / 2;
        if (barAt(mid) >= bar) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    return hi;
}

describe('the song clock', () => {
    test('wakes within a tick of each target bar, across tempo changes', async () => {
        await fc.assert(
            fc.property(
                fc.array(
                    fc.record({
                        at: fc.integer({ max: 30_000, min: 0 }),
                        bpm: fc.integer({ max: 300, min: 30 }),
                    }),
                    { maxLength: 5, minLength: 1 },
                ),
                fc.integer({ max: 7, min: 1 }),
                fc.array(fc.integer({ max: 30, min: 0 }), { minLength: 1 }),
                fc.array(fc.integer({ max: 32, min: 1 }), {
                    maxLength: 8,
                    minLength: 1,
                }),
                (changes, beatsPerBar, lateness, quarterSteps) => {
                    const tempos = [
                        { at: 0, bpm: changes[0].bpm },
                        ...changes
                            .slice(1)
                            .sort((a, b) => a.at - b.at)
                            .filter(({ at }) => at > 0),
                    ];
                    const { advanceTo, barAt, clock, now } = rig(
                        tempos,
                        beatsPerBar,
                        lateness,
                    );
                    const targets = quarterSteps.reduce<number[]>(
                        (acc, step) => [...acc, (acc.at(-1) ?? 0) + step / 4],
                        [],
                    );
                    const woke: number[] = [];
                    let ticks = 0;
                    clock.run((reading) => {
                        ticks++;
                        while (
                            woke.length < targets.length &&
                            reading.bar >= targets[woke.length]
                        ) {
                            woke.push(now());
                        }
                        return targets[woke.length] ?? null;
                    });
                    const end = 60_000;
                    advanceTo(end);
                    clock.stop();
                    const maxLate = Math.max(...lateness);
                    for (const [i, target] of targets.entries()) {
                        const at = crossing(barAt, target, end - 200);
                        if (at === null) {
                            continue;
                        }
                        expect(woke[i]).toBeDefined();
                        expect(woke[i] - at).toBeLessThanOrEqual(
                            TICK_MS + maxLate + 1,
                        );
                    }
                    // It never spins: at most one tick per millisecond.
                    expect(ticks).toBeLessThanOrEqual(end);
                },
            ),
            fuzzOptions(100),
        );
    });

    test('waits a tick at most, and while stopped or with nothing to wait for', () => {
        const reading = {
            bar: 3.5,
            barsPerMs: 0.001,
            beatsPerBar: 4,
            playing: true,
        };
        expect(delayUntil(reading, 3.55)).toBe(50);
        expect(delayUntil(reading, 9)).toBe(TICK_MS);
        expect(delayUntil(reading, 3)).toBe(1);
        expect(delayUntil(reading, null)).toBe(TICK_MS);
        expect(delayUntil({ ...reading, playing: false }, 3.55)).toBe(TICK_MS);
    });

    test('reads the session bar under a session clock, else bar and phase', () => {
        const transport = {
            bar: 4,
            barPhase: 0.25,
            bpm: 120,
            isPlaying: true,
            sessionBar: 17.5,
            sessionClockActive: false,
            timeSigDenominator: 8,
            timeSigNumerator: 6,
        };
        expect(readingOf(transport)).toEqual({
            bar: 4.25,
            barsPerMs: 120 / 60_000 / 3,
            beatsPerBar: 6,
            playing: true,
        });
        expect(readingOf({ ...transport, sessionClockActive: true }).bar).toBe(
            17.5,
        );
    });
});
