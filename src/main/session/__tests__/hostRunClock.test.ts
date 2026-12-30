import { describe, expect, it } from 'vitest';
import type { SessionClockState } from '../../../shared/sessionTypes';
import { barAtHostMs, hostMsAtBar, toLocalClockConfig } from '../clockSync';
import { retimeClock, scheduleRunClock } from '../hostRunClock';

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
                { denominator: 4, numerator: 4, tempo },
                switchingBuffer,
                null,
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

describe('a tempo that changes without a run', () => {
    it('carries on from the same place in the bar', () => {
        const next = retimeClock(playing, 6_000, 60);
        expect(barAtHostMs(next, 6_000)).toBeCloseTo(2.5);
        expect(barAtHostMs(next, 8_000)).toBeCloseTo(3);
        expect(next.restartEpoch).toBe(3);
    });

    it('lets playback that is on its way start when it would', () => {
        const next = retimeClock(playing, 900, 60);
        expect(hostMsAtBar(next, 0)).toBe(1_000);
        expect(next.tempo).toBe(60);
    });

    it('leaves another patch as it plays until the change lands', () => {
        const switching: SessionClockState = {
            ...playing,
            nextDenominator: 4,
            nextNumerator: 4,
            nextOriginBar: 4,
            nextResetBar: true,
            nextTempo: 90,
        };
        expect(retimeClock(switching, 6_000, 60)).toEqual({
            ...switching,
            nextTempo: 60,
        });
    });

    it('reaches a change that waits for its bar', () => {
        const waiting: SessionClockState = {
            ...playing,
            nextDenominator: 4,
            nextNumerator: 3,
            nextOriginBar: 4,
            nextTempo: 90,
        };
        const next = retimeClock(waiting, 6_000, 60);
        expect(next).toMatchObject({
            nextNumerator: 3,
            nextOriginBar: 4,
            nextTempo: 60,
        });
        expect(hostMsAtBar(next, 4)).toBe(12_000);
    });
});
