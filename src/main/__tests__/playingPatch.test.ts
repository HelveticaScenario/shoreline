import { describe, expect, it } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import { CommittedSlots } from '../committedSlots';
import { createPlayingPatchReader } from '../playingPatch';
import { submittedRun } from './submittedRun';

function engine(transport: Partial<TransportSnapshot>, stopped = false) {
    return {
        getTransportState: () =>
            ({
                bar: 0,
                barPhase: 0,
                bpm: 120,
                isPlaying: true,
                lastAppliedUpdateId: 0,
                lastCancelledUpdateId: 0,
                timeSigDenominator: 4,
                timeSigNumerator: 4,
                ...transport,
            }) as TransportSnapshot,
        isStopped: () => stopped,
    };
}

describe('the patch the engine plays', () => {
    it('is the latest applied run, at the bar its transport has reached', () => {
        const slots = new CommittedSlots();
        const first = "bass: $saw('c2')\n";
        const second = "bass: $saw('e2')\n";
        slots.record('a', first, submittedRun(first), 1);
        slots.record('a', second, submittedRun(second), 2);
        const read = createPlayingPatchReader(
            engine({
                bar: 3,
                barPhase: 0.5,
                bpm: 96,
                lastAppliedUpdateId: 1,
                timeSigNumerator: 7,
                timeSigDenominator: 8,
            }),
            slots,
        );
        expect(read()).toMatchObject({
            bar: 3.5,
            denominator: 8,
            numerator: 7,
            source: first,
            sourceId: 'a',
            tempo: 96,
        });
    });

    it('is nothing while the engine is stopped or has applied no run', () => {
        const slots = new CommittedSlots();
        const source = "bass: $saw('c2')\n";
        slots.record('a', source, submittedRun(source), 4);
        expect(createPlayingPatchReader(engine({}, true), slots)()).toBeNull();
        expect(
            createPlayingPatchReader(
                engine({ lastAppliedUpdateId: 3 }),
                slots,
            )(),
        ).toBeNull();
        expect(
            createPlayingPatchReader(
                engine({ lastAppliedUpdateId: 4, lastCancelledUpdateId: 4 }),
                slots,
            )(),
        ).toBeNull();
    });
});
