import { describe, expect, it } from 'vitest';
import type { SessionClockState } from '../../../shared/sessionTypes';
import { toLocalClockConfig } from '../clockSync';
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
