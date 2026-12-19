import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { SessionClockState } from '../../../shared/sessionTypes';
import { barAtHostMs, hostMsAtBar, toLocalClockConfig } from '../clockSync';
import { scheduleRunClock } from '../hostRunClock';

const playing: SessionClockState = {
    denominator: 4,
    numerator: 4,
    originBar: 0,
    originHostMs: 1_000,
    playing: true,
    restartEpoch: 3,
    tempo: 120,
};

describe('the restart epoch of a run', () => {
    it('changes only when the run restarts the transport', () => {
        const meta = { denominator: 4, numerator: 4, tempo: 120 };
        const run = (
            clock: SessionClockState,
            trigger: 'Immediate' | 'NextBar',
            switchingBuffer: boolean,
            tempo = 120,
        ) =>
            scheduleRunClock(
                clock,
                5_000,
                trigger,
                '',
                { ...meta, tempo },
                switchingBuffer,
            ).clock.restartEpoch;

        expect(run(playing, 'Immediate', true)).toBe(4);
        expect(run({ ...playing, playing: false }, 'Immediate', false)).toBe(4);
        expect(run(playing, 'Immediate', false)).toBe(3);
        expect(run(playing, 'Immediate', false, 140)).toBe(3);
        expect(run(playing, 'NextBar', true)).toBe(3);
    });

    it('reaches the engine with the clock config', () => {
        expect(toLocalClockConfig(playing, 150).restartEpoch).toBe(3);
    });
});

const meta = (tempo: number, numerator = 4, denominator = 4) => ({
    denominator,
    numerator,
    tempo,
});

/** Playing at 120 in 4/4, with a change to 140 pending at bar 8. */
const pending: SessionClockState = {
    ...playing,
    nextDenominator: 4,
    nextNumerator: 4,
    nextOriginBar: 8,
    nextTempo: 140,
};

/** Host time within bar 6 of `playing`, 2 s a bar. */
const IN_BAR_6 = playing.originHostMs + 6.5 * 2_000;

const pendingOf = (clock: SessionClockState) => ({
    nextOriginBar: clock.nextOriginBar,
    nextTempo: clock.nextTempo,
    tempo: clock.tempo,
});

describe('a run that keeps the latest scheduled rate', () => {
    it.each(['Immediate', 'NextBeat', 'NextBar'] as const)(
        'leaves a pending transition where it is (%s)',
        (trigger) => {
            const { clock } = scheduleRunClock(
                pending,
                IN_BAR_6,
                trigger,
                '',
                meta(140),
                false,
                8,
            );
            expect(pendingOf(clock)).toEqual(pendingOf(pending));
        },
    );

    it.each(['Immediate', 'NextBeat'] as const)(
        'lands with a pending transition, never before it (%s)',
        (trigger) => {
            const { atBar } = scheduleRunClock(
                pending,
                IN_BAR_6,
                trigger,
                '',
                meta(140),
                false,
            );
            expect(atBar).toBe(pending.nextOriginBar);
        },
    );

    it('at the active rate schedules nothing', () => {
        const { atBar, clock } = scheduleRunClock(
            playing,
            IN_BAR_6,
            'NextBar',
            '',
            meta(120),
            false,
        );
        expect(atBar).toBe(7);
        expect(clock).toEqual(playing);
    });
});

describe('a run that changes the rate', () => {
    it('lands no earlier than the last run still waiting', () => {
        const { atBar, clock } = scheduleRunClock(
            playing,
            IN_BAR_6,
            'NextBeat',
            '',
            meta(90),
            false,
            7,
        );
        expect(atBar).toBe(7);
        expect(pendingOf(clock)).toEqual({
            nextOriginBar: 7,
            nextTempo: 90,
            tempo: 120,
        });
    });

    it('immediate, waits for the last run still waiting', () => {
        const { atBar, clock } = scheduleRunClock(
            pending,
            IN_BAR_6,
            'Immediate',
            '',
            meta(90),
            false,
            8,
        );
        expect(atBar).toBe(8);
        expect(pendingOf(clock)).toEqual({
            nextOriginBar: 8,
            nextTempo: 90,
            tempo: 120,
        });
    });

    it('immediate, with nothing waiting changes the rate at once', () => {
        const { atBar, clock } = scheduleRunClock(
            playing,
            IN_BAR_6,
            'Immediate',
            '',
            meta(90),
            false,
        );
        expect(atBar).toBeUndefined();
        expect(clock.tempo).toBe(90);
        expect(clock.originHostMs).toBe(IN_BAR_6);
        expect(clock.originBar).toBeCloseTo(6.5);
        expect(clock.nextOriginBar).toBeUndefined();
    });

    it('back to the active rate drops the pending transition at its bar', () => {
        const { atBar, clock } = scheduleRunClock(
            pending,
            IN_BAR_6,
            'NextBar',
            '',
            meta(120),
            false,
            8,
        );
        expect(atBar).toBe(8);
        expect(clock).toEqual(playing);
    });
});

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 500);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const rateArbitrary = fc.record({
    denominator: fc.constantFrom(4, 8),
    numerator: fc.integer({ max: 7, min: 2 }),
    tempo: fc.integer({ max: 200, min: 60 }),
});

describe('a run that keeps the clock settings', () => {
    it('never moves a pending transition, and lands no earlier than it', async () => {
        await fc.assert(
            fc.property(
                rateArbitrary,
                fc.option(
                    fc.record({
                        bars: fc.integer({ max: 4, min: 1 }),
                        rate: rateArbitrary,
                    }),
                    { nil: undefined },
                ),
                fc.double({ max: 0.999, min: 0, noNaN: true }),
                fc.constantFrom('Immediate', 'NextBeat', 'NextBar'),
                fc.option(fc.integer({ max: 12, min: 0 }), { nil: undefined }),
                (rate, transition, progress, trigger, unlanded) => {
                    const active: SessionClockState = {
                        ...playing,
                        ...rate,
                        originBar: 2,
                    };
                    const clock: SessionClockState = transition
                        ? {
                              ...active,
                              nextDenominator: transition.rate.denominator,
                              nextNumerator: transition.rate.numerator,
                              nextOriginBar: 2 + transition.bars,
                              nextTempo: transition.rate.tempo,
                          }
                        : active;
                    const horizon = transition
                        ? hostMsAtBar(active, 2 + transition.bars)
                        : hostMsAtBar(active, 6);
                    const now =
                        active.originHostMs +
                        progress * (horizon - active.originHostMs);
                    const kept = transition?.rate ?? rate;
                    const scheduled = scheduleRunClock(
                        clock,
                        now,
                        trigger,
                        '',
                        kept,
                        false,
                        unlanded === undefined
                            ? undefined
                            : barAtHostMs(active, now) + unlanded / 4,
                    );
                    expect(scheduled.clock).toEqual(clock);
                    if (transition) {
                        expect(scheduled.atBar).toBeGreaterThanOrEqual(
                            2 + transition.bars,
                        );
                    }
                },
            ),
            { numRuns: NUM_RUNS, path: PATH, seed: SEED },
        );
    });
});

describe("a song's cue", () => {
    const landing = (floor: number | undefined, tempo = 120) =>
        scheduleRunClock(
            playing,
            5_000,
            'NextBar',
            '',
            meta(tempo),
            false,
            undefined,
            floor,
        );

    it('lands on the bar it is for, never before the next bar it can reach', () => {
        expect(landing(undefined).atBar).toBe(3);
        expect(landing(6).atBar).toBe(6);
        expect(landing(1).atBar).toBe(3);
    });

    it('carries a tempo change to the bar it is for', () => {
        const { atBar, clock } = landing(6, 140);
        expect(atBar).toBe(6);
        expect(clock).toMatchObject({ nextOriginBar: 6, nextTempo: 140 });
    });
});
