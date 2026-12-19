import { describe, expect, it } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { CommittedSlots } from '../committedSlots';
import { SlotRegistry } from '../dsl/slotRegistry';
import { createPlayingPatchReader } from '../playingPatch';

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
        isStopped: () => stopped,
    };
}

describe('the patch the engine plays', () => {
    it('is the latest applied run, at the bar its transport has reached', () => {
        const slots = new CommittedSlots();
        const first = "bass: $saw('c2')\n";
        const second = "bass: $saw('e2')\n";
        slots.record(
            'a',
            first,
            new SlotRegistry().planMerge(treeOf(first)),
            1,
        );
        slots.record(
            'a',
            second,
            new SlotRegistry().planMerge(treeOf(second)),
            2,
        );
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
        const slots = new CommittedSlots();
        slots.record(undefined, broken, plan, 1);
        const played = createPlayingPatchReader(
            engine({ lastAppliedUpdateId: 1 }),
            slots,
        )();
        expect(played?.sourceId).toBeNull();
        expect(played?.source).toContain("$sine('e4')");
        expect(played?.source).not.toContain('nope');
    });

    it('is nothing while the engine is stopped or has applied no run', () => {
        const slots = new CommittedSlots();
        const source = "bass: $saw('c2')\n";
        slots.record(
            'a',
            source,
            new SlotRegistry().planMerge(treeOf(source)),
            4,
        );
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
