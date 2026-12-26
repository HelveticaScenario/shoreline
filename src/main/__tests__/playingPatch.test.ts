import { describe, expect, it } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import { createPlayingPatchReader } from '../playingPatch';
import { SubmittedRuns } from '../submittedRuns';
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
        const runs = new SubmittedRuns();
        const first = "bass: $saw('c2')\n";
        const second = "bass: $saw('e2')\n";
        runs.record('a', first, submittedRun(), 1, true);
        runs.record('a', second, submittedRun(), 2, true);
        const read = createPlayingPatchReader(
            engine({
                bar: 3,
                barPhase: 0.5,
                bpm: 96,
                lastAppliedUpdateId: 1,
                timeSigNumerator: 7,
                timeSigDenominator: 8,
            }),
            runs,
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
        const runs = new SubmittedRuns();
        const source = "bass: $saw('c2')\n";
        runs.record('a', source, submittedRun(), 4, true);
        expect(createPlayingPatchReader(engine({}, true), runs)()).toBeNull();
        expect(
            createPlayingPatchReader(
                engine({ lastAppliedUpdateId: 3 }),
                runs,
            )(),
        ).toBeNull();
        expect(
            createPlayingPatchReader(
                engine({ lastAppliedUpdateId: 4, lastCancelledUpdateId: 4 }),
                runs,
            )(),
        ).toBeNull();
    });
});
