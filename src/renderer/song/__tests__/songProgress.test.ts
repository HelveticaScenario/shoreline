import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { fuzzOptions } from '../../../main/song/__tests__/fuzzRuns';
import type { SongState } from '../../../shared/song/songTypes';
import {
    arrangedAt,
    cueProgress,
    holding,
    itemProgress,
    nextText,
    progressText,
} from '../songProgress';

const reading = (bar: number, barPhase = 0) => ({
    bar,
    barPhase,
    sessionBar: 0,
    sessionClockActive: false,
});

const cue = { at: 4, bars: 8, label: 'drop-a', launch: false, line: 3 };
const FRESH: SongState['time'] = {
    next: null,
    now: { arranged: 0, rate: 1, song: 0 },
};
const playing = (
    over: Partial<Pick<SongState, 'cue' | 'startBar' | 'time' | 'held'>> = {},
) => ({ cue, held: false, startBar: 0, time: FRESH, ...over });

/** A hold waiting for song bar 6. */
const HOLD_AHEAD: SongState['time'] = {
    next: { arranged: 6, holds: 'before', rate: 0, song: 6 },
    now: { arranged: 0, rate: 1, song: 0 },
};

/** Held from song bar 6 at arrangement bar 6, resumed at song bar 10. */
const HELD_THEN_RESUMED: SongState['time'] = {
    next: { arranged: 6, rate: 1, song: 10 },
    now: { arranged: 6, holds: 'before', rate: 0, song: 6 },
};

describe('arrangedAt', () => {
    test('follows song bars without a map, and on a fresh one', () => {
        expect(arrangedAt(null, 7.5)).toBe(7.5);
        expect(arrangedAt(FRESH, 7.5)).toBe(7.5);
    });

    test('stands still under a hold and carries on from where it stood', () => {
        expect(arrangedAt(HELD_THEN_RESUMED, 6)).toBe(6);
        expect(arrangedAt(HELD_THEN_RESUMED, 9.9)).toBe(6);
        expect(arrangedAt(HELD_THEN_RESUMED, 10)).toBe(6);
        expect(arrangedAt(HELD_THEN_RESUMED, 12.5)).toBe(8.5);
    });

    test('stands at the first breakpoint before it applies', () => {
        const landing: SongState['time'] = {
            next: null,
            now: { arranged: 32, rate: 1, song: 20 },
        };
        expect(arrangedAt(landing, 18)).toBe(32);
        expect(arrangedAt(landing, 21)).toBe(33);
    });

    test('never runs backwards across random breakpoints', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 64, min: 0 }),
                fc.integer({ max: 64, min: 0 }),
                fc.integer({ max: 16, min: 0 }),
                fc.constantFrom<0 | 1>(0, 1),
                fc.constantFrom<0 | 1>(0, 1),
                fc.array(fc.double({ max: 200, min: -10, noNaN: true }), {
                    maxLength: 20,
                }),
                (song, arranged, gap, rate, nextRate, bars) => {
                    const time: SongState['time'] = {
                        next: {
                            arranged: arranged + rate * gap,
                            rate: nextRate,
                            song: song + gap,
                        },
                        now: { arranged, rate, song },
                    };
                    const sorted = [...bars].sort((a, b) => a - b);
                    const arrangedBars = sorted.map((s) => arrangedAt(time, s));
                    for (let i = 1; i < arrangedBars.length; i++) {
                        expect(arrangedBars[i]).toBeGreaterThanOrEqual(
                            arrangedBars[i - 1],
                        );
                    }
                },
            ),
            fuzzOptions(200),
        );
    });
});

describe('itemProgress', () => {
    test('counts a cue in arrangement bars, standing still and marked held under a hold', () => {
        expect(
            itemProgress(playing({ time: HOLD_AHEAD }), reading(5, 0.5)),
        ).toEqual({ bar: 2, bars: 8, held: false, phase: 0.5 });
        expect(
            itemProgress(playing({ time: HOLD_AHEAD }), reading(7)),
        ).toMatchObject({ bar: 3, held: true });
        const state = playing({ time: HELD_THEN_RESUMED });
        expect(itemProgress(state, reading(9, 0.25))).toEqual({
            bar: 3,
            bars: 8,
            held: true,
            phase: 0.25,
        });
        expect(itemProgress(state, reading(12))).toMatchObject({
            bar: 5,
            held: false,
        });
    });

    test('counts a launch in song bars, a hold or not', () => {
        const launch = { ...cue, at: 7, bars: null, launch: true };
        expect(
            itemProgress(
                playing({ cue: launch, held: true, time: HELD_THEN_RESUMED }),
                reading(9),
            ),
        ).toEqual({ bar: 3, bars: null, held: true, phase: 0 });
    });

    test('reads the held flag without a map', () => {
        expect(
            itemProgress(playing({ held: true, time: null }), reading(5)),
        ).toMatchObject({ bar: 2, held: true });
    });

    test('knows nothing before the song knows its start or the transport reads', () => {
        expect(
            itemProgress(playing({ startBar: null }), reading(3)),
        ).toBeNull();
        expect(itemProgress(playing(), null)).toBeNull();
        expect(itemProgress(playing({ cue: null }), reading(3))).toBeNull();
    });
});

describe('progressText and nextText', () => {
    test('show the bar, its length and a hold', () => {
        expect(progressText({ bar: 5, bars: 8, held: false, phase: 0 })).toBe(
            'bar 5 / 8',
        );
        expect(
            progressText({ bar: 5, bars: null, held: false, phase: 0 }),
        ).toBe('bar 5');
        expect(progressText({ bar: 5, bars: 8, held: true, phase: 0 })).toBe(
            'bar 5 / 8 · held',
        );
    });

    test('names the bar the next item starts on, from 1', () => {
        expect(nextText({ ...cue, at: 8 })).toBe('next · bar 9');
    });
});

describe('cueProgress', () => {
    test('names no cue while none plays', () => {
        expect(cueProgress(playing({ cue: null }), reading(3))).toBeNull();
    });

    test('names the cue alone until the song knows its start', () => {
        expect(cueProgress(playing({ startBar: null }), reading(3))).toBe(
            'drop-a',
        );
        expect(cueProgress(playing(), null)).toBe('drop-a');
    });

    test('counts bars into the cue from 1, and never past its length', () => {
        const state = playing({ startBar: 10 });
        expect(cueProgress(state, reading(14))).toBe('drop-a · bar 1 / 8');
        expect(cueProgress(state, reading(18, 0.5))).toBe('drop-a · bar 5 / 8');
        expect(cueProgress(state, reading(12))).toBe('drop-a · bar 1 / 8');
        expect(cueProgress(state, reading(40))).toBe('drop-a · bar 8 / 8');
    });

    test('marks a held cue', () => {
        expect(
            cueProgress(playing({ time: HELD_THEN_RESUMED }), reading(8)),
        ).toBe('drop-a · bar 3 / 8 · held');
    });

    test('reads the session bar under a session clock', () => {
        expect(
            cueProgress(playing({ startBar: 10 }), {
                ...reading(0),
                sessionBar: 16.2,
                sessionClockActive: true,
            }),
        ).toBe('drop-a · bar 3 / 8');
    });

    test('a queued cue counts without an end', () => {
        expect(
            cueProgress(playing({ cue: { ...cue, bars: null } }), reading(30)),
        ).toBe('drop-a · bar 27');
    });

    test('the bar shown stays within 1 and the cue length, held or not', async () => {
        await fc.assert(
            fc.property(
                fc.double({ max: 64, min: 0.25, noNaN: true }),
                fc.double({ max: 1000, min: -1000, noNaN: true }),
                fc.constantFrom(FRESH, HOLD_AHEAD, HELD_THEN_RESUMED, null),
                (bars, bar, time) => {
                    const shown = cueProgress(
                        playing({ cue: { ...cue, bars }, time }),
                        reading(bar),
                    )!;
                    const [, at, total] =
                        /bar (\d+) \/ (\d+)(?: · held)?$/.exec(shown)!;
                    expect(Number(at)).toBeGreaterThanOrEqual(1);
                    expect(Number(at)).toBeLessThanOrEqual(Number(total));
                    expect(Number(total)).toBe(Math.ceil(bars));
                },
            ),
            fuzzOptions(200),
        );
    });
});

describe('holding', () => {
    const running = { arranged: 0, rate: 1 as const, song: 0 };
    const held = {
        arranged: 4,
        holds: 'before' as const,
        rate: 0 as const,
        song: 4,
    };
    test('is where the song is headed: a waiting breakpoint, else whether it stands still', () => {
        expect(holding({ held: false, time: null })).toBe(false);
        expect(holding({ held: true, time: { next: null, now: held } })).toBe(
            true,
        );
        expect(
            holding({ held: false, time: { next: held, now: running } }),
        ).toBe(true);
        expect(
            holding({
                held: true,
                time: { next: { ...running, song: 6 }, now: held },
            }),
        ).toBe(false);
    });
});
