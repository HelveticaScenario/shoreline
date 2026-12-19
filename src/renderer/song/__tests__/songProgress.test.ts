import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { fuzzOptions } from '../../../main/song/__tests__/fuzzRuns';
import { cueProgress } from '../songProgress';

const reading = (bar: number, barPhase = 0) => ({
    bar,
    barPhase,
    sessionBar: 0,
    sessionClockActive: false,
});

describe('cueProgress', () => {
    const cue = { at: 4, bars: 8, label: 'drop-a', line: 3 };

    test('names no cue while none plays', () => {
        expect(cueProgress({ cue: null, startBar: 0 }, reading(3))).toBeNull();
    });

    test('names the cue alone until the song knows its start', () => {
        expect(cueProgress({ cue, startBar: null }, reading(3))).toBe('drop-a');
        expect(cueProgress({ cue, startBar: 0 }, null)).toBe('drop-a');
    });

    test('counts bars into the cue from 1, and never past its length', () => {
        expect(cueProgress({ cue, startBar: 10 }, reading(14))).toBe(
            'drop-a · bar 1 / 8',
        );
        expect(cueProgress({ cue, startBar: 10 }, reading(18, 0.5))).toBe(
            'drop-a · bar 5 / 8',
        );
        expect(cueProgress({ cue, startBar: 10 }, reading(12))).toBe(
            'drop-a · bar 1 / 8',
        );
        expect(cueProgress({ cue, startBar: 10 }, reading(40))).toBe(
            'drop-a · bar 8 / 8',
        );
    });

    test('reads the session bar under a session clock', () => {
        expect(
            cueProgress(
                { cue, startBar: 10 },
                { ...reading(0), sessionBar: 16.2, sessionClockActive: true },
            ),
        ).toBe('drop-a · bar 3 / 8');
    });

    test('a queued cue counts without an end', () => {
        expect(
            cueProgress(
                { cue: { ...cue, bars: null }, startBar: 0 },
                reading(30),
            ),
        ).toBe('drop-a · bar 27');
    });

    test('the bar shown stays within 1 and the cue length', async () => {
        await fc.assert(
            fc.property(
                fc.double({ max: 64, min: 0.25, noNaN: true }),
                fc.double({ max: 1000, min: -1000, noNaN: true }),
                (bars, bar) => {
                    const shown = cueProgress(
                        { cue: { ...cue, bars }, startBar: 0 },
                        reading(bar),
                    )!;
                    const [, at, total] = /bar (\d+) \/ (\d+)$/.exec(shown)!;
                    expect(Number(at)).toBeGreaterThanOrEqual(1);
                    expect(Number(at)).toBeLessThanOrEqual(Number(total));
                    expect(Number(total)).toBe(Math.ceil(bars));
                },
            ),
            fuzzOptions(200),
        );
    });
});
