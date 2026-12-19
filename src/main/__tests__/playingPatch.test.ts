import { describe, expect, it } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { SlotRegistry } from '../dsl/slotRegistry';
import { createPlayingPatchReader } from '../playingPatch';
import { UpdateLedger } from '../updateLedger';
import { recordWhole, wholeOutcomes } from './updateLedgerFixture';

const treeOf = (source: string) =>
    buildPatchDocumentTree(parseShoreline(source, { recover: true }));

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
        cancelQueuedUpdate: () => {},
        isStopped: () => stopped,
    };
}

describe('the patch the engine plays', () => {
    it('is the latest applied run, at the bar its transport has reached', () => {
        const slots = new UpdateLedger(
            wholeOutcomes({ applied: 1, cancelled: 0 }),
        );
        const first = "bass: $saw('c2')\n";
        const second = "bass: $saw('e2')\n";
        recordWhole(slots, 'a', first, 1);
        recordWhole(slots, 'a', second, 2);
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

    it('plays the held snapshot of a slot that failed, not the text that failed', () => {
        const good = "bass: $saw('c2')\nlead: $sine('e4')\n";
        const broken = "bass: $saw('c2')\nlead: $sine('e4').nope()\n";
        const registry = new SlotRegistry();
        registry.commit(registry.planMerge(treeOf(good)).nextCommitted);
        const plan = registry.planMerge(
            treeOf(broken),
            new Map([['track:lead', 'nope is not a function']]),
        );
        const slots = new UpdateLedger(
            wholeOutcomes({ applied: 1, cancelled: 0 }),
        );
        recordWhole(slots, undefined, broken, 1, { plan });
        const played = createPlayingPatchReader(
            engine({ lastAppliedUpdateId: 1 }),
            slots,
        )();
        expect(played?.sourceId).toBeNull();
        expect(played?.source).toContain("$sine('e4')");
        expect(played?.source).not.toContain('nope');
    });

    it('is nothing while the engine is stopped or has applied no run', () => {
        const outcomes = { applied: 3, cancelled: 0 };
        const slots = new UpdateLedger(wholeOutcomes(outcomes));
        recordWhole(slots, 'a', "bass: $saw('c2')\n", 4);
        expect(createPlayingPatchReader(engine({}, true), slots)()).toBeNull();
        expect(createPlayingPatchReader(engine({}), slots)()).toBeNull();
        outcomes.cancelled = 4;
        expect(createPlayingPatchReader(engine({}), slots)()).toBeNull();
    });
});
